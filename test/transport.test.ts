// The stream to a machine: frames followed by their headers across any split (open requests, idleness), the start
// command's checks, a missing daemon put there within the same start, a failed start's words, the idle close (never
// while a request is open), and the first bytes reaching the client only once the start resolved.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { daemonFile, MISSING_EXIT, startCommand } from "../daemon.ts";
import { FrameTracker, IDLE_END, openStream } from "../transport.ts";
import { FakeBoxd, type FakeStream, frame } from "./fake-boxd.ts";

const DAEMON = daemonFile(new TextEncoder().encode("a daemon"));
const TOKEN = "ab12";

/** Events a transport reports, collected. */
function sink() {
	const got = { data: [] as string[], logs: [] as string[], ends: [] as string[] };
	return {
		got,
		events: {
			data: (chunk: Uint8Array) => void got.data.push(new TextDecoder().decode(chunk)),
			log: (text: string) => void got.logs.push(text),
			end: (reason: unknown) => void got.ends.push(String(reason)),
		},
	};
}

describe("FrameTracker", () => {
	it("follows requests across chunks split anywhere and counts only non-ping frames as activity", () => {
		const t = new FrameTracker();
		t.daemon(new TextEncoder().encode("motd noise\nPI-ENV ab12\n"));
		const request = frame(1, 7, { op: "exec" }, new Uint8Array(100));
		for (const byte of request) t.client(new Uint8Array([byte]));
		assert.equal(t.open, 1);
		assert.equal(t.idleFor(0), false, "an open request is never idle");
		const result = frame(2, 7, {});
		t.daemon(result.subarray(0, 3));
		t.daemon(result.subarray(3));
		assert.equal(t.open, 0);
		const later = Date.now() + 60_000;
		assert.equal(t.idleFor(30_000, later), true);
		t.client(frame(6, 0));
		assert.equal(t.idleFor(30_000, later), true, "a ping is no activity");
	});

	it("doesn't count pi-env's HTTP helper as keeping the stream open, and reads long requests", () => {
		const t = new FrameTracker();
		t.client(frame(1, 3, { op: "process", argv: ["/x/pi-env", "http", "--token", "ab"] }));
		assert.equal(t.open, 0, "the helper keeps nothing awake");
		t.client(frame(1, 4, { op: "process", argv: ["npx", "server"] }));
		assert.equal(t.open, 1, "another program does");
		const long = frame(1, 5, { op: "write", path: "/x", pad: "y".repeat(20_000) }, new Uint8Array(1000));
		t.client(long.subarray(0, 10));
		t.client(long.subarray(10));
		t.client(frame(1, 6, { op: "lstat", path: "/x" }));
		assert.equal(t.open, 3, "a request with long JSON and the one after it");
	});

	it("reads the daemon's first frame in the same chunk as its sync line", () => {
		const t = new FrameTracker();
		t.client(frame(1, 1, { op: "hello" }));
		const sync = new TextEncoder().encode("PI-ENV ab12\n");
		const both = new Uint8Array(sync.length + frame(2, 1).length);
		both.set(sync);
		both.set(frame(2, 1), sync.length);
		t.daemon(both);
		assert.equal(t.open, 0);
	});
});

describe("the start command", () => {
	it("checks the daemon's SHA-256 and passes the token as an argument, never inside the script", () => {
		const argv = startCommand(DAEMON, TOKEN);
		assert.deepEqual(argv.slice(0, 2), ["sh", "-c"]);
		assert.match(argv[2]!, new RegExp(DAEMON.sha256));
		assert.match(argv[2]!, new RegExp(`exit ${MISSING_EXIT}`));
		assert.doesNotMatch(argv[2]!, /ab12/);
		assert.deepEqual(argv.slice(3), ["pi-env", TOKEN]);
	});

	it("refuses a token that isn't hex", () => {
		assert.throws(() => startCommand(DAEMON, "ab; rm -rf ~"));
	});
});

describe("openStream", () => {
	const target = (api: FakeBoxd, idleMs = 0) => ({ api, machine: "m1", daemon: async () => DAEMON, idleMs });

	it("puts a missing daemon there and starts it again within the same start", async () => {
		const api = new FakeBoxd();
		api.onStream = (stream: FakeStream) => {
			if (api.streams.length === 1) stream.exit(MISSING_EXIT);
			else stream.stdout.push("PI-ENV ab12\n");
		};
		const { got, events } = sink();
		await openStream(target(api), TOKEN, events, new AbortController().signal);
		assert.equal(api.count("write"), 1, "uploaded once");
		assert.equal(api.streams.length, 2, "started again");
		// The bytes arrive on the next turns of the event loop: up to 2 s on a busy machine.
		for (let i = 0; i < 200 && got.data.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
		assert.deepEqual(got.data, ["PI-ENV ab12\n"]);
	});

	it("says why a start failed, with the daemon's own words", async () => {
		const api = new FakeBoxd();
		api.onStream = (stream) => {
			stream.stderr.push("no space left on device");
			setTimeout(() => stream.exit(1), 5);
		};
		const { events } = sink();
		await assert.rejects(
			openStream(target(api), TOKEN, events, new AbortController().signal),
			/exited at its start \(code 1\)/,
		);
	});

	it("hands the first bytes over only after the start resolved", async () => {
		const api = new FakeBoxd();
		api.onStream = (stream) => stream.stdout.push("PI-ENV ab12\n");
		const { got, events } = sink();
		const transport = await openStream(target(api), TOKEN, events, new AbortController().signal);
		assert.deepEqual(got.data, [], "nothing before the caller had the transport");
		await new Promise((r) => setTimeout(r, 0));
		assert.deepEqual(got.data, ["PI-ENV ab12\n"]);
		await transport.close();
	});

	it("closes an idle stream so the machine can hibernate, but never while a request is open", async () => {
		const api = new FakeBoxd();
		api.onStream = (stream) => stream.stdout.push("PI-ENV ab12\n");
		const { got, events } = sink();
		const transport = await openStream(target(api, 50), TOKEN, events, new AbortController().signal);
		transport.write(frame(1, 1, { op: "exec" }));
		await new Promise((r) => setTimeout(r, 200));
		assert.deepEqual(got.ends, [], "an open request keeps it");
		api.streams[0]!.stdout.push(frame(2, 1));
		await new Promise((r) => setTimeout(r, 200));
		assert.deepEqual(got.ends, [IDLE_END]);
		assert.equal(api.streams[0]!.ended, true, "stdin closed: the daemon ends its work");
	});

	it("cancels the stream when its connection closes during the start", async () => {
		const api = new FakeBoxd();
		const abort = new AbortController();
		api.onStream = () => abort.abort();
		const { events } = sink();
		await assert.rejects(openStream(target(api), TOKEN, events, abort.signal), /closed while it started/);
		assert.equal(api.streams[0]!.closed, true);
	});
});
