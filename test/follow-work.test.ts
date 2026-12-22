// An agent ticket's Work follow (`followWork`): its channels close each time Work goes; Work back within the grace
// keeps the ticket; Work gone for the whole grace (the session ended) releases it, once.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type Context, BACKGROUND_CONTEXT as context, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { followWork } from "../access.ts";

/** Work as a value the test sets, and `waitFor` over it. */
function work(initial: boolean) {
	let now = initial;
	const waiters = new Set<{ want: boolean; resolve: () => void }>();
	return {
		set(value: boolean) {
			now = value;
			for (const waiter of [...waiters])
				if (waiter.want === now) {
					waiters.delete(waiter);
					waiter.resolve();
				}
		},
		waitFor(want: boolean, c: Context): Promise<void> {
			if (now === want) return Promise.resolve();
			return new Promise((resolve, reject) => {
				const waiter = { want, resolve };
				waiters.add(waiter);
				c.abortSignal?.addEventListener("abort", () => {
					waiters.delete(waiter);
					reject(new Error("aborted"));
				});
			});
		},
	};
}

const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("an agent ticket's Work follow", () => {
	it("closes the channels when Work goes, and keeps the ticket when it comes back in time", async () => {
		const w = work(true);
		const seen: string[] = [];
		const stop = new AbortController();
		const done = followWork(
			(want, c) => w.waitFor(want, c),
			{ close: () => seen.push("close"), release: () => seen.push("release") },
			200,
			withAbortSignal(stop.signal, context),
		);
		w.set(false);
		await tick(20);
		w.set(true);
		await tick(300);
		assert.deepEqual(seen, ["close"]);
		stop.abort();
		await done;
		assert.deepEqual(seen, ["close"], "an abort releases nothing: its owner does");
	});

	it("releases the ticket once Work stays gone for the grace, and ends", async () => {
		const w = work(true);
		const seen: string[] = [];
		const done = followWork(
			(want, c) => w.waitFor(want, c),
			{ close: () => seen.push("close"), release: () => seen.push("release") },
			50,
			context,
		);
		w.set(false);
		await done;
		assert.deepEqual(seen, ["close", "release"]);
	});
});
