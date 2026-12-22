// The server's relay for every pi-env connection a session's worker makes to a boxd machine. The worker never gets
// the boxd API key: it connects to a local socket of the server's, sends `<ticket> <token>\n`, and the server opens
// the stream to the machine with the account's key and passes the bytes both ways. A ticket is random, one per holder
// of a machine; revoking it, or closing a holder's or a machine's channels, ends its connections at once, those still
// opening included. A refusal answers only `error <reason>`: the details stay in the server's log. A worker that
// reads too slowly loses its channel instead of growing the server's memory. The socket sits in a private folder
// (mode 0700) and is no boundary between processes of the server's own OS user, as with the SSH hosts' sockets.

import { createHash, randomBytes } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Transport, TransportEvents } from "@earendil-works/pi-roam/v1/server";
import { BoxdProblem } from "./boxd-api.ts";
import { LINE_MAX, type RelayTarget } from "./relayed.ts";

/** What a ticket stands for: its holder's key and machine. */
export type Ticketed = { readonly key: string; readonly machine: string };

/** Opens `ticketed`'s channel for pi-env session `token`; `signal` aborts an opening its connection left. */
export type OpenChannel<T extends Ticketed> = (
	ticketed: T,
	token: string,
	events: TransportEvents,
	signal: AbortSignal,
) => Promise<Transport>;

/** Bytes waiting for a worker past which its channel is closed: it reads too slowly. */
export const UNSENT_MAX = 64 * 1024 * 1024;

/** The relay: see the file's head. */
export class Relay<T extends Ticketed> {
	readonly socket: string;
	readonly #server: Server;
	readonly #dir: string | undefined;
	readonly #tickets = new Map<string, T>();
	readonly #byKey = new Map<string, string>();
	readonly #open = new Map<string, Set<Socket>>();
	readonly #log: (text: string) => void;
	readonly #unsentMax: number;

	private constructor(
		socket: string,
		server: Server,
		dir: string | undefined,
		log: (text: string) => void,
		unsentMax: number,
	) {
		this.socket = socket;
		this.#server = server;
		this.#dir = dir;
		this.#log = log;
		this.#unsentMax = unsentMax;
	}

	/** Starts the relay of the Pi whose data directory is `dataDir`, opening channels with `open`. */
	static async start<T extends Ticketed>(
		dataDir: string,
		open: OpenChannel<T>,
		log: (text: string) => void = () => {},
		unsentMax = UNSENT_MAX,
	): Promise<Relay<T>> {
		const name = `pi-roam-boxd-${createHash("sha256").update(dataDir).digest("hex").slice(0, 8)}`;
		let dir: string | undefined;
		let socket: string;
		if (process.platform === "win32") socket = `\\\\.\\pipe\\${name}-${randomBytes(8).toString("hex")}`;
		else {
			// Unix socket paths take about 100 bytes: a short private folder in the temporary folder.
			dir = join(tmpdir(), name);
			await rm(dir, { recursive: true, force: true });
			await mkdir(dir, { mode: 0o700 });
			socket = join(dir, "relay.sock");
		}
		const relay: Relay<T> = new Relay(
			socket,
			createServer((client) => relay.#serve(client, open)),
			dir,
			log,
			unsentMax,
		);
		await new Promise<void>((resolve, reject) => {
			relay.#server.once("error", reject);
			relay.#server.listen(socket, () => resolve());
		});
		return relay;
	}

	/** The target of `ticketed`'s holder: the socket and its ticket, the same while it isn't revoked. */
	issue(ticketed: T): RelayTarget {
		let ticket = this.#byKey.get(ticketed.key);
		if (ticket === undefined) {
			ticket = randomBytes(32).toString("hex");
			this.#byKey.set(ticketed.key, ticket);
			this.#tickets.set(ticket, ticketed);
		}
		return { socket: this.socket, ticket };
	}

	/** Revokes holder `key`'s ticket and closes its connections. */
	revoke(key: string): void {
		const ticket = this.#byKey.get(key);
		if (ticket !== undefined) this.#tickets.delete(ticket);
		this.#byKey.delete(key);
		this.close(key);
	}

	/** Revokes every ticket of machine `machine`, closing their connections. */
	revokeMachine(machine: string): void {
		for (const ticketed of [...this.#tickets.values()]) if (ticketed.machine === machine) this.revoke(ticketed.key);
	}

	/** Closes holder `key`'s connections, opening or open; its ticket stays. */
	close(key: string): void {
		for (const client of this.#open.get(key) ?? []) client.destroy();
	}

	/** Closes every connection of machine `machine`; the tickets stay. */
	closeMachine(machine: string): void {
		for (const ticketed of this.#tickets.values()) if (ticketed.machine === machine) this.close(ticketed.key);
	}

	/** Closes the socket and every connection through it, and removes its folder. */
	async end(): Promise<void> {
		for (const key of [...this.#open.keys()]) this.close(key);
		await new Promise<void>((resolve) => this.#server.close(() => resolve()));
		if (this.#dir !== undefined) await rm(this.#dir, { recursive: true, force: true });
	}

	/** Serves one connection: its line, then the machine's channel. */
	#serve(client: Socket, open: OpenChannel<T>): void {
		let transport: Transport | undefined;
		const opening = new AbortController();
		let head = Buffer.alloc(0);
		const onHead = (chunk: Buffer) => {
			head = Buffer.concat([head, chunk]);
			const end = head.indexOf("\n");
			if (end < 0 && head.length > LINE_MAX) client.destroy();
			if (end < 0) return;
			client.off("data", onHead);
			client.pause();
			const [ticket = "", token = ""] = head.subarray(0, end).toString("utf8").split(" ");
			const rest = head.subarray(end + 1);
			void this.#connect(client, open, ticket, token, opening.signal).then((opened) => {
				transport = opened;
				if (opened === undefined) return;
				if (rest.length > 0) opened.write(rest);
				client.on("data", (data: Buffer) => opened.write(data));
				client.resume();
			});
		};
		client.on("data", onHead);
		client.on("error", () => client.destroy());
		client.on("close", () => {
			opening.abort();
			void transport?.close();
		});
	}

	/** Opens ticket `ticket`'s channel for `token` with its bytes to `client`, answering the connection's line. */
	async #connect(
		client: Socket,
		open: OpenChannel<T>,
		ticket: string,
		token: string,
		signal: AbortSignal,
	): Promise<Transport | undefined> {
		const ticketed = this.#tickets.get(ticket);
		if (ticketed === undefined || !/^[0-9a-f]{1,64}$/.test(token)) {
			client.end("error stale\n");
			return undefined;
		}
		const held = this.#open.get(ticketed.key) ?? new Set();
		this.#open.set(ticketed.key, held.add(client));
		client.on("close", () => {
			held.delete(client);
			if (held.size === 0 && this.#open.get(ticketed.key) === held) this.#open.delete(ticketed.key);
		});
		// The daemon's bytes go after the `ok` line: what comes before it waits here (bounded), and so does its end.
		let answered = false;
		let endedEarly = false;
		const early: Uint8Array[] = [];
		let earlyBytes = 0;
		const events: TransportEvents = {
			data: (chunk) => {
				if (client.destroyed) return;
				if (!answered) {
					early.push(chunk);
					earlyBytes += chunk.length;
					if (earlyBytes > this.#unsentMax) client.destroy();
					return;
				}
				client.write(chunk);
				// A worker that doesn't read: its channel goes, not the server's memory.
				if (client.writableLength > this.#unsentMax) {
					this.#log("boxd: a worker read too slowly; its channel to the machine was closed");
					client.destroy();
				}
			},
			log: () => {},
			end: () => {
				if (!answered) {
					endedEarly = true;
					return;
				}
				client.end();
			},
		};
		try {
			const transport = await open(ticketed, token, events, signal);
			if (client.destroyed) {
				void transport.close();
				return undefined;
			}
			client.write("ok\n");
			answered = true;
			for (const chunk of early.splice(0)) client.write(chunk);
			// The stream ended while it opened: its end goes after its bytes.
			if (endedEarly) client.end();
			return transport;
		} catch (error) {
			this.#log(`boxd: a worker's channel could not open: ${(error as Error).message}`);
			if (!client.destroyed) client.end(`error ${reasonOf(error)}\n`);
			return undefined;
		}
	}
}

/** A refusal's reason as a worker gets it: a message key or a problem's code, never the error's words. */
export function reasonOf(error: unknown): string {
	if (error instanceof BoxdProblem) return error.code;
	const key = (error as { readonly details?: { readonly message?: { readonly key?: unknown } } } | undefined)?.details
		?.message?.key;
	return typeof key === "string" && /^[A-Za-z]{1,40}$/.test(key) ? key : "connect";
}
