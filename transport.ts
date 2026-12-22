// pi-env's byte stream to a boxd machine (`Transport`): `pi-env serve` started through boxd's streaming exec, no
// terminal, stdin and stdout carrying pi-env's frames, stderr its diagnostic text. No SSH.
//
// The start waits for the daemon's first bytes, so a daemon missing or changed is put there (`deployDaemon`) and started
// again within the same start, and a start that fails says why in its error.
//
// An idle stream is closed: pi-env pings every 5 s, and that traffic would keep a machine awake that boxd should
// hibernate. The stream counts as idle when no request is open (every request the client sent has its result or
// error) and no frame but pings went either way for `idleMs`. A long request (a command, an attached terminal, a
// watch) keeps it open however quiet it is; pi-env's HTTP helper, which runs as long as its connection, does not. The client sees the stream end and starts a new one at its next request;
// kept terminals live on in their holders on the machine.

import type { Transport, TransportEvents } from "@earendil-works/pi-roam/v1/server";
import type { BoxdApi, BoxdStream } from "./boxd-api.ts";
import { type DaemonFile, deployDaemon, MISSING_EXIT, startCommand } from "./daemon.ts";

/** What a stream to one machine needs. */
export type StreamTarget = {
	readonly api: BoxdApi;
	readonly machine: string;
	/** The daemon for the machine's system; called again after a failed check (the machine may have changed). */
	readonly daemon: () => Promise<DaemonFile>;
	/** Closes the stream after this long without a request or other traffic; `0`: never. */
	readonly idleMs: number;
	/** Diagnostic text: the daemon's stderr and the transport's own notes. Never a credential. */
	readonly log?: (text: string) => void;
};

/** How long a start may wait for the daemon's first bytes (a machine waking from hibernation included). */
export const FIRST_BYTES_MS = 90_000;

/** How often idleness is checked. */
const IDLE_CHECK_MS = 5_000;

/** Why a stream was closed for idleness: what the client logs as the end of the connection. */
export const IDLE_END = "closed while idle, so the machine can hibernate";

/** pi-env's frame types (`docs/protocol.md`, "Frames"). */
const REQUEST = 1;
const RESULT = 2;
const ERROR = 3;
const PING = 6;

/** Opens pi-env's byte stream to `target` for session `token`. */
export async function openStream(
	target: StreamTarget,
	token: string,
	events: TransportEvents,
	signal: AbortSignal,
): Promise<Transport> {
	let daemon = await target.daemon();
	let started = await startDaemon(target, daemon, token, signal);
	if (started.kind === "missing") {
		target.log?.("boxd: putting pi-env on the machine");
		daemon = await target.daemon();
		await deployDaemon(target.api, target.machine, daemon);
		started = await startDaemon(target, daemon, token, signal);
	}
	if (started.kind === "missing")
		throw new Error("boxd: pi-env could not be started on the machine after putting it there");
	return attach(target, started, events, signal);
}

type Started =
	| { kind: "started"; stream: BoxdStream; first: Uint8Array; rest: AsyncIterator<Uint8Array> }
	| { kind: "missing" };

/** Starts the daemon and waits for its first stdout bytes, or its exit, or the stream's failure. */
async function startDaemon(
	target: StreamTarget,
	daemon: DaemonFile,
	token: string,
	signal: AbortSignal,
): Promise<Started> {
	if (signal.aborted) throw new Error("boxd: the connection was closed while it started");
	const stream = target.api.stream(target.machine, startCommand(daemon, token));
	const stdout = stream.stdout[Symbol.asyncIterator]();
	const stderr: string[] = [];
	void (async () => {
		try {
			for await (const chunk of stream.stderr) {
				const text = new TextDecoder().decode(chunk);
				if (stderr.join("").length < 4096) stderr.push(text);
				target.log?.(text);
			}
		} catch {
			// The stream's failure is told by stdout.
		}
	})();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const onAbort = () => stream.close();
	signal.addEventListener("abort", onAbort, { once: true });
	try {
		const late = new Promise<"late">((resolve) => {
			timer = setTimeout(() => resolve("late"), FIRST_BYTES_MS);
		});
		const first = await Promise.race([stdout.next(), late]);
		if (first === "late") {
			stream.close();
			throw new Error(`boxd: pi-env did not answer within ${FIRST_BYTES_MS / 1000} s`);
		}
		if (first.done !== true) return { kind: "started", stream, first: first.value, rest: stdout };
		// stdout ended before a byte: the command exited.
		const code = await stream.wait().catch(() => -1);
		if (code === MISSING_EXIT) return { kind: "missing" };
		throw new Error(`boxd: pi-env exited at its start (code ${code}): ${stderr.join("").trim().slice(0, 500)}`);
	} catch (error) {
		stream.close();
		if (signal.aborted) throw new Error("boxd: the connection was closed while it started");
		throw error;
	} finally {
		clearTimeout(timer);
		signal.removeEventListener("abort", onAbort);
	}
}

/** The transport over a started stream: its first bytes and the rest to `events`, idleness watched. */
function attach(
	target: StreamTarget,
	{ stream, first, rest }: { stream: BoxdStream; first: Uint8Array; rest: AsyncIterator<Uint8Array> },
	events: TransportEvents,
	signal: AbortSignal,
): Transport {
	let over = false;
	const tracker = new FrameTracker();
	const end = (reason: string) => {
		if (over) return;
		over = true;
		clearInterval(idle);
		signal.removeEventListener("abort", onAbort);
		events.end(reason);
	};
	const idle =
		target.idleMs > 0
			? setInterval(
					() => {
						if (!tracker.idleFor(target.idleMs)) return;
						target.log?.(`boxd: ${IDLE_END}`);
						stream.end();
						stream.close();
						end(IDLE_END);
					},
					Math.min(IDLE_CHECK_MS, target.idleMs),
				)
			: undefined;
	idle?.unref?.();
	const onAbort = () => stream.close();
	signal.addEventListener("abort", onAbort, { once: true });
	// After this start resolved and its caller has the transport: events may begin only then.
	setImmediate(() => {
		if (over) return;
		tracker.daemon(first);
		events.data(first);
		void (async () => {
			try {
				for await (const chunk of { [Symbol.asyncIterator]: () => rest }) {
					if (over) break;
					tracker.daemon(chunk);
					events.data(chunk);
				}
				const code = await stream.wait();
				end(`pi-env on the machine exited (code ${code})`);
			} catch (error) {
				end(`the connection to the machine was lost: ${(error as Error).message}`);
			}
		})();
	});
	return {
		write: (data) => {
			if (over) return;
			tracker.client(data);
			stream.write(data);
		},
		close: async () => {
			if (over) return;
			// Closing stdin ends the daemon's work as pi-env defines it; the cancel after a moment ends what is left.
			stream.end();
			await Promise.race([stream.wait().catch(() => undefined), new Promise((r) => setTimeout(r, 3_000))]);
			stream.close();
			end("closed");
		},
	};
}

/**
 * Follows pi-env's frames in both directions by their headers only (length, type, id): which requests are open, and
 * when a frame other than a ping last went either way.
 */
export class FrameTracker {
	readonly #open = new Set<number>();
	#last = Date.now();
	readonly #fromClient = new HeaderReader((type, id, json) => {
		if (type !== PING) this.#last = Date.now();
		if (type === REQUEST && !isHttpHelper(json)) this.#open.add(id);
	});
	readonly #fromDaemon = new HeaderReader((type, id) => {
		if (type !== PING) this.#last = Date.now();
		if (type === RESULT || type === ERROR) this.#open.delete(id);
	});
	// The daemon's sync line `PI-ENV <token>\n` comes before its first frame.
	#synced = false;
	#line = "";

	/** Bytes the client sent. */
	client(bytes: Uint8Array): void {
		this.#fromClient.push(bytes);
	}

	/** Bytes the daemon sent. */
	daemon(bytes: Uint8Array): void {
		if (this.#synced) {
			this.#fromDaemon.push(bytes);
			return;
		}
		// Anything before the sync line is noise the client discards; the line ends at the first newline after `PI-ENV`.
		let index = 0;
		while (index < bytes.length && !this.#synced) {
			const char = bytes[index++]!;
			this.#line += String.fromCharCode(char);
			if (char === 0x0a) {
				if (this.#line.startsWith("PI-ENV ")) this.#synced = true;
				this.#line = "";
			} else if (this.#line.length > 200) this.#line = "";
		}
		if (this.#synced && index < bytes.length) this.#fromDaemon.push(bytes.subarray(index));
	}

	/** How many requests are open. */
	get open(): number {
		return this.#open.size;
	}

	/** Whether no request is open and nothing but pings went for `ms`. */
	idleFor(ms: number, now = Date.now()): boolean {
		return this.#open.size === 0 && now - this.#last >= ms;
	}
}

/** The most JSON of a request read to tell what it is; longer JSON is skipped. */
const JSON_MAX = 8192;

/**
 * Reads frames out of a byte stream split anyhow: each frame's type and id, and a request's JSON when it is short; the
 * rest of a frame is skipped.
 */
class HeaderReader {
	readonly #onFrame: (type: number, id: number, json: string | undefined) => void;
	readonly #header = new Uint8Array(13);
	#have = 0;
	#skip = 0;
	/** A request's JSON being read: its bytes, how many are still to come, and the frame's rest after them. */
	#json: { bytes: Uint8Array; have: number; after: number; type: number; id: number } | undefined;

	constructor(onFrame: (type: number, id: number, json: string | undefined) => void) {
		this.#onFrame = onFrame;
	}

	push(bytes: Uint8Array): void {
		let index = 0;
		while (index < bytes.length) {
			if (this.#skip > 0) {
				const n = Math.min(this.#skip, bytes.length - index);
				this.#skip -= n;
				index += n;
				continue;
			}
			const json = this.#json;
			if (json !== undefined) {
				const n = Math.min(json.bytes.length - json.have, bytes.length - index);
				json.bytes.set(bytes.subarray(index, index + n), json.have);
				json.have += n;
				index += n;
				if (json.have < json.bytes.length) return;
				this.#json = undefined;
				this.#onFrame(json.type, json.id, new TextDecoder().decode(json.bytes));
				this.#skip = json.after;
				continue;
			}
			const n = Math.min(13 - this.#have, bytes.length - index);
			this.#header.set(bytes.subarray(index, index + n), this.#have);
			this.#have += n;
			index += n;
			if (this.#have < 13) return;
			this.#have = 0;
			const view = new DataView(this.#header.buffer);
			// `length` counts the bytes after its own field: type, id and the JSON's length (9) are read already.
			const rest = Math.max(0, view.getUint32(0) - 9);
			const type = view.getUint8(4);
			const id = view.getUint32(5);
			const jsonLength = Math.min(view.getUint32(9), rest);
			if (type === REQUEST && jsonLength > 0 && jsonLength <= JSON_MAX) {
				this.#json = { bytes: new Uint8Array(jsonLength), have: 0, after: rest - jsonLength, type, id };
				continue;
			}
			this.#onFrame(type, id, undefined);
			this.#skip = rest;
		}
	}
}

/**
 * Whether a request is pi-env's HTTP helper (`pi-env http`, which `connectionFetch` starts once and keeps): it runs
 * as long as the connection does, so it keeps nothing awake. A stream closed under it ends it; the next request starts
 * it again.
 */
function isHttpHelper(json: string | undefined): boolean {
	if (json === undefined) return false;
	try {
		const request = JSON.parse(json) as { op?: unknown; argv?: unknown };
		return request.op === "process" && Array.isArray(request.argv) && request.argv[1] === "http";
	} catch {
		return false;
	}
}
