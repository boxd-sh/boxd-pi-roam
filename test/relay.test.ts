// The server's relay for workers: the daemon's first bytes reach a worker only after the `ok` line (even when the
// stream hands them over before its opening resolved), an unknown ticket and a failed opening are refused with a
// reason and no details, revoking a machine closes its channels, and a worker that doesn't read loses its channel
// instead of growing the server's memory.

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { BoxdProblem } from "../boxd-api.ts";
import { type OpenChannel, Relay, type Ticketed } from "../relay.ts";
import { relayed } from "../relayed.ts";

/** A boxd key's prefix, put together so no file holds a key-like text. */
const PREFIX = ["bxd", ""].join("_");

let dir: string;
before(async () => {
	dir = await mkdtemp(join(tmpdir(), "boxd-relay-test-"));
});
after(() => rm(dir, { recursive: true, force: true }));

/** A transport that answers with `first` before its opening resolved, and records what it was sent. */
function echoing(first: string, sent: string[]): OpenChannel<Ticketed> {
	return async (_ticket, _token, events) => {
		events.data(new TextEncoder().encode(first));
		return { write: (data) => void sent.push(new TextDecoder().decode(data)), close: () => {} };
	};
}

describe("the relay", () => {
	it("sends the ok line before the daemon's first bytes, and passes the worker's bytes on", async () => {
		const sent: string[] = [];
		const relay = await Relay.start(join(dir, "a"), echoing("PI-ENV ab12\n", sent));
		try {
			const target = relay.issue({ key: "m1 server", machine: "m1" });
			const got: string[] = [];
			const ended = Promise.withResolvers<string>();
			const transport = await relayed(target, "ab12", {
				data: (chunk) => void got.push(new TextDecoder().decode(chunk)),
				log: () => {},
				end: (reason) => ended.resolve(String(reason)),
			});
			transport.write(new TextEncoder().encode("frame"));
			await new Promise((r) => setTimeout(r, 50));
			assert.deepEqual(got, ["PI-ENV ab12\n"]);
			assert.deepEqual(sent, ["frame"]);
			relay.revokeMachine("m1");
			assert.match(await ended.promise, /closed/);
		} finally {
			await relay.end();
		}
	});

	it("refuses an unknown ticket and a failed opening, saying only why", async () => {
		const relay = await Relay.start(join(dir, "b"), async () => {
			throw new Error(`${PREFIX}secret details stay on the server`);
		});
		try {
			const events = { data: () => {}, log: () => {}, end: () => {} };
			await assert.rejects(relayed({ socket: relay.socket, ticket: "nope" }, "ab", events), /\(stale\)/);
			const target = relay.issue({ key: "m1 server", machine: "m1" });
			await assert.rejects(relayed(target, "ab", events), (error: Error) => {
				assert.match(error.message, /\(connect\)/);
				assert.doesNotMatch(error.message, /secret/);
				return true;
			});
		} finally {
			await relay.end();
		}
	});

	it("closes the channel of a worker that doesn't read", async () => {
		const big = "x".repeat(64 * 1024);
		let push: ((chunk: Uint8Array) => void) | undefined;
		const logs: string[] = [];
		const relay = await Relay.start(
			join(dir, "c"),
			async (_t, _token, events) => {
				push = events.data;
				return { write: () => {}, close: () => {} };
			},
			(text) => void logs.push(text),
			256 * 1024,
		);
		try {
			const target = relay.issue({ key: "m1 server", machine: "m1" });
			const socket = connect(relay.socket);
			const closed = new Promise<void>((resolve) => socket.on("close", () => resolve()));
			socket.on("connect", () => socket.write(`${target.ticket} ab12\n`));
			await new Promise((r) => socket.once("data", r));
			socket.pause();
			for (let i = 0; i < 400 && push !== undefined; i++) push(new TextEncoder().encode(big));
			assert.ok(
				logs.some((line) => line.includes("read too slowly")),
				"the slow worker's channel went",
			);
			// Read what got through: then the closed channel ends here too.
			socket.resume();
			await closed;
		} finally {
			await relay.end();
		}
	});

	it("passes on a stream's end that came while it opened, after its bytes", async () => {
		const relay = await Relay.start(join(dir, "d"), async (_t, _token, events) => {
			events.data(new TextEncoder().encode("PI-ENV ab12\n"));
			events.end("pi-env exited at once");
			return { write: () => {}, close: () => {} };
		});
		try {
			const target = relay.issue({ key: "m1 server", machine: "m1" });
			const got: string[] = [];
			const ended = Promise.withResolvers<string>();
			await relayed(target, "ab12", {
				data: (chunk) => void got.push(new TextDecoder().decode(chunk)),
				log: () => {},
				end: (reason) => ended.resolve(String(reason)),
			});
			assert.match(await ended.promise, /closed/);
			assert.deepEqual(got, ["PI-ENV ab12\n"]);
		} finally {
			await relay.end();
		}
	});

	it("tells a refused worker the reason's key, never the details", async () => {
		const relay = await Relay.start(join(dir, "e"), async () => {
			throw new BoxdProblem("badKey", `${PREFIX}secret was refused`);
		});
		try {
			const target = relay.issue({ key: "m1 server", machine: "m1" });
			await assert.rejects(relayed(target, "ab", { data: () => {}, log: () => {}, end: () => {} }), /\(badKey\)$/);
		} finally {
			await relay.end();
		}
	});
});
