// The plugin's page parts on page stand-ins:
// - the connection's make form stages the key through the person's draft (only its handle goes into the make's input),
//   holds Make until a test of exactly these fields passed, says which step failed, and a change after a pass holds it
//   again;
// - a created machine's Settings: its facts, a problem in plain words, Delete on boxd only after its exact name is
//   typed, and the line that removing it from Pi keeps it at boxd; an attached machine offers no delete.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, standIn } from "@earendil-works/pi-roam/v1/testing/page";
import { type MakeState, useThing } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { AccountMake } from "../account-make.tsx";
import { type AccountInput, BoxdDraft, BoxdMachine, type TestResult } from "../contract.ts";
import { MachineSettings } from "../machine-settings.tsx";
import { messages } from "../messages.ts";
import machinesWeb from "../web.tsx";
import { COPIES_NONE } from "./copies-stand-in.ts";
import { assertListItemsInLists } from "./list-items.ts";

const pi = ids.workspace("pi");
const box = ids.thing("b1", BoxdMachine);

let page: PageStandIns | undefined;
afterEach(async () => {
	try {
		if (page !== undefined) assertListItemsInLists();
	} finally {
		await page?.close(context);
	}
});

const PASSED: TestResult = {
	ok: true,
	steps: [
		{ step: "key", ok: true, message: messages.message("keyOk"), details: "" },
		{ step: "org", ok: true, message: messages.message("orgOk", "acme"), details: "" },
		{ step: "machines", ok: true, message: messages.message("machinesOk", "3"), details: "" },
	],
};
const BAD_KEY: TestResult = {
	ok: false,
	steps: [
		{ step: "key", ok: false, message: messages.message("badKey"), details: "invalid api key" },
		{ step: "org", ok: false, message: messages.message("notTested"), details: "" },
		{ step: "machines", ok: false, message: messages.message("notTested"), details: "" },
	],
};

/**
 * A page's errors but the one this world can't help: it has no transcript plugin, so the Preview panel's entry in
 * the session's parts waits unread.
 */
export function withoutPanel(errors: readonly unknown[]): unknown[] {
	return errors.filter((error) => (error as { registry?: string }).registry !== "pi.transcript.session-parts");
}

/** Sets an input's value as a person types it. */
async function type(on: PageStandIns, selector: string, text: string): Promise<void> {
	const field = await waitFor(() => {
		const found = document.querySelector<HTMLInputElement>(selector);
		assert.ok(found !== null, selector);
		return found;
	});
	await on.user.clear(field);
	await on.user.type(field, text);
}

describe("the connection's make form", () => {
	async function opened(result: TestResult) {
		const staged: string[] = [];
		const states: MakeState<AccountInput>[] = [];
		const on = await pageStandIns(
			{
				builtIns: ["things"],
				facets: [{ name: "boxd.machines", facet: machinesWeb }],
				serve: [
					{
						serve: (host) =>
							host.serve(
								BoxdDraft,
								() => ({
									stageKey: async ({ key }) => {
										staged.push(key);
										return `handle-${staged.length}`;
									},
									test: async () => result,
									machines: async () => [],
									snapshots: async () => [],
								}),
								{ admit: () => constant(allow({})) },
							),
					},
				],
			},
			context,
		);
		page = on;
		on.render(
			<AccountMake
				blocked={false}
				onState={(state) => {
					states.push(state);
				}}
				workspace={pi}
			/>,
		);
		return { on, staged, states };
	}

	it("stages the key, and is ready with its handle once the test passed", async () => {
		const { on, staged, states } = await opened(PASSED);
		await type(on, "[data-boxd-key]", "secret-test-value");
		assert.match(document.body.textContent!, /`boxd auth keys create <name>`/);
		await type(on, "[data-boxd-org]", "acme");
		assert.equal(states.at(-1)?.kind, "missing", "Make waits for a test");
		await on.user.click(document.querySelector("[data-boxd-test-run]")!);
		await waitFor(() => assert.equal(states.at(-1)?.kind, "ready"));
		const ready = states.at(-1) as Extract<MakeState<AccountInput>, { kind: "ready" }>;
		assert.deepEqual(ready.input, { key: "handle-1", org: "acme", region: "" });
		assert.deepEqual(staged, ["secret-test-value"]);
		assert.equal(JSON.stringify(states).includes("secret-test-value"), false, "the key is in no make state");
		// A change after the pass holds Make again.
		await type(on, "[data-boxd-region]", "fra");
		await waitFor(() => assert.equal(states.at(-1)?.kind, "missing"));
		assert.deepEqual(withoutPanel(on.errors), []);
	});

	it("says which step failed and holds Make", async () => {
		const { on, states } = await opened(BAD_KEY);
		await type(on, "[data-boxd-key]", "revoked-test-key");
		await on.user.click(document.querySelector("[data-boxd-test-run]")!);
		await waitFor(() => assert.ok(document.querySelector('[data-boxd-step="key"][data-boxd-step-ok="false"]')));
		assert.match(document.querySelector("[data-boxd-test]")!.textContent!, /boxd refused the API key/);
		assert.match(document.querySelector("[data-boxd-test]")!.textContent!, /invalid api key/);
		assert.equal(states.at(-1)?.kind, "missing");
	});
});

describe("a machine's Settings", () => {
	async function opened(
		origin: "created" | "attached",
		ticks: string[],
		phase: "ready" | "deleted" = "ready",
		status = "running",
	) {
		const deletes: string[] = [];
		const on = await pageStandIns(
			{
				builtIns: ["things", "preferences", "environments"],
				tree: {
					workspace: pi,
					kind: ids.kind("pi.things.pi"),
					name: "Pi",
					things: [{ thing: box, kind: BoxdMachine.name, name: "Build box", ticks }],
				},
				facets: [{ name: "boxd.machines", facet: machinesWeb }],
				serve: [
					standIn(BoxdMachine, () => ({
						status: constant("ready" as const),
						account: () => constant("a1"),
						origin: () => constant(origin),
						boxd: () => constant({ id: "id-1", name: "pi-roam-abc", region: "fra", status }),
						settings: () =>
							constant(origin === "created" ? { size: "2x8" as const, hibernateAfterMinutes: 30 } : null),
						phase: () => constant(phase),
						problem: () =>
							constant({ message: messages.message("unreachable"), details: "connect ECONNREFUSED" }),
						refresh: async () => null,
						hibernate: async () => null,
						retryCreate: async () => null,
						deleteOnBoxd: async ({ name }) => {
							deletes.push(name);
							return null;
						},
						...COPIES_NONE,
					})),
				],
			},
			context,
		);
		page = on;
		Element.prototype.getAnimations = () => [];
		on.render(<Settings />);
		return { on, deletes };
	}

	function Settings() {
		const hold = useThing(BoxdMachine, pi, box, []);
		return hold.kind === "ready" ? (
			<MachineSettings held={hold.held} kept={null} readOnly={false} route={NO_ROUTE} thing={box} workspace={pi} />
		) : null;
	}
	const NO_ROUTE = { value: undefined, inner: [], go: () => {}, replace: () => {} };

	it("deletes a created machine only after its exact name is typed", async () => {
		const { on, deletes } = await opened("created", ["read", "use", "edit", "remove"]);
		await waitFor(() => assert.ok(document.querySelector("[data-boxd-facts]")));
		assert.match(document.querySelector("[data-boxd-facts]")!.textContent!, /pi-roam-abc · fra/);
		assert.match(document.querySelector("[data-boxd-problem]")!.textContent!, /can't reach boxd/);
		const run = () => document.querySelector<HTMLButtonElement>("[data-boxd-delete-run]")!;
		await waitFor(() => assert.equal(run().disabled, true));
		await type(on, "[data-boxd-delete-name]", "pi-roam-ab");
		assert.equal(run().disabled, true, "a name that isn't its own");
		await type(on, "[data-boxd-delete-name]", "pi-roam-abc");
		await waitFor(() => assert.equal(run().disabled, false));
		await on.user.click(run());
		await waitFor(() => assert.deepEqual(deletes, ["pi-roam-abc"]));
		assert.ok(document.body.textContent!.includes("Removing this machine from Pi keeps it at boxd"));
	});

	it("says when it hibernates and what wakes it, with no Hibernate now", async () => {
		await opened("created", ["read", "use", "edit", "remove"]);
		await waitFor(() => assert.ok(document.querySelector("[data-boxd-created-settings]")));
		assert.equal(
			document.querySelector("[data-boxd-created-settings]")!.textContent,
			"2 vCPU, 8 GB · hibernates after 30 min without use",
		);
		assert.match(document.querySelector("[data-boxd-wake-note]")!.textContent!, /the Terminals list on this page/);
		// A page that lists the machine's terminals wakes it again at once: a button here could not keep it asleep.
		assert.equal(document.querySelector("[data-boxd-hibernate-now]"), null);
	});

	it("says how to remove a machine deleted at boxd", async () => {
		await opened("created", ["read", "use", "edit", "remove"], "deleted", "destroyed");
		await waitFor(() => assert.ok(document.querySelector("[data-boxd-phase-line]")));
		assert.ok(document.body.textContent!.includes("Delete under Manage removes it from Pi too"));
		assert.ok(!document.body.textContent!.includes("keeps it at boxd"));
		assert.equal(document.querySelector("[data-boxd-delete]"), null);
	});

	it("offers the delete again when a delete was cut short", async () => {
		await opened("created", ["read", "use", "edit", "remove"], "deleted", "running");
		await waitFor(() => assert.ok(document.querySelector("[data-boxd-delete]")));
		assert.ok(!document.body.textContent!.includes("It is gone at boxd"));
	});

	it("offers no delete for an attached machine, nor to an Editor", async () => {
		await opened("attached", ["read", "use", "edit", "remove"]);
		await waitFor(() => assert.ok(document.querySelector("[data-boxd-origin='attached']")));
		assert.equal(document.querySelector("[data-boxd-delete]"), null);
		await page!.close(context);
		page = undefined;
		await opened("created", ["read", "use", "edit"]);
		await waitFor(() => assert.ok(document.querySelector("[data-boxd-facts]")));
		assert.equal(document.querySelector("[data-boxd-delete]"), null);
	});
});
