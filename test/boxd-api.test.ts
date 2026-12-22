// What a boxd failure becomes: the SDK's error classes as the codes people read, anything like a key scrubbed from the
// details, a call cut off at its limit; and the names and limits of created machines.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { APIStatusError, AuthenticationError, ConflictError, NotFoundError, RateLimitError } from "@boxd-sh/sdk";
import { idleMsFor, labelsOf, machineNameFor } from "../access.ts";
import { BoxdProblem, call, problemOf, scrub, sdkApi } from "../boxd-api.ts";

/** A boxd key's prefix, put together so no file holds a key-like text. */
const PREFIX = ["bxd", ""].join("_");

describe("problems", () => {
	it("classifies the SDK's errors", () => {
		assert.equal(problemOf(new AuthenticationError("bad")).code, "badKey");
		assert.equal(problemOf(new NotFoundError("gone")).code, "notFound");
		assert.equal(problemOf(new ConflictError("busy")).code, "conflict");
		assert.equal(problemOf(new RateLimitError("slow")).code, "rateLimited");
		assert.equal(problemOf(new Error("odd")).code, "unknown");
		// A call cut off by the SDK's deadline is passing (it may still finish), never a refusal.
		assert.equal(
			problemOf(new APIStatusError("4 DEADLINE_EXCEEDED: Deadline exceeded after 59.9s")).code,
			"timedOut",
		);
	});

	it("never carries a key in its details", () => {
		const problem = problemOf(new Error(`refused ${PREFIX}AbC123_xyz for org`));
		assert.equal(problem.details, `refused ${PREFIX}… for org`);
		assert.equal(scrub(`a ${PREFIX}q-w_e and ${PREFIX}r`), `a ${PREFIX}… and ${PREFIX}…`);
	});

	it("cuts a call off at its limit", async () => {
		await assert.rejects(
			call(() => new Promise(() => {}), 20),
			(error: unknown) => error instanceof BoxdProblem && error.code === "timedOut",
		);
	});
});

describe("created machines", () => {
	it("are named by their thing, the same each time", () => {
		assert.equal(machineNameFor("pi-roam-", "thing-1"), machineNameFor("pi-roam-", "thing-1"));
		assert.match(machineNameFor("pi-roam-", "thing-1"), /^pi-roam-[0-9a-f]{10}$/);
	});

	it("take an operator's labels as k=v pairs", () => {
		assert.deepEqual(labelsOf("team=infra, env=test,bad"), { team: "infra", env: "test" });
	});

	it("close idle streams sooner than boxd hibernates, never for a machine that never hibernates", () => {
		assert.equal(idleMsFor(0, 300_000), 0);
		assert.equal(idleMsFor(undefined, 300_000), 0);
		assert.equal(idleMsFor(60, 300_000), 30_000);
		assert.equal(idleMsFor(14_400, 300_000), 300_000);
		assert.equal(idleMsFor(10, 300_000), 15_000);
	});
});

describe("the SDK client", () => {
	it("is never made without a key: the SDK would read the environment's credentials instead", () => {
		for (const key of ["", "   "])
			assert.throws(
				() => sdkApi(key, { org: "", region: "" }),
				(error: unknown) => error instanceof BoxdProblem && error.code === "badKey",
			);
	});
});
