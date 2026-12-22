// The page parts for copies and agents, on page stand-ins:
// - a machine's Settings asks before a fork, says what comes along and, for a machine Pi didn't make, that the fork
//   is isolated; one question sends one request id with the delete-after asked for; it shows who made the machine
//   (an agent, with its session) and what it is a copy of, with what still listens in it;
// - Save a snapshot says what a snapshot holds and shows its progress in seconds;
// - the make form offers Create from a snapshot, listing each with its size and date;
// - a connection's Settings: agents can create machines is off until switched on; snapshots list, and only one this
//   Pi saved offers Delete, after its name is typed.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, standIn } from "@earendil-works/pi-roam/v1/testing/page";
import { type MakeState, useThing } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { AccountSettings } from "../account-settings.tsx";
import {
	AGENT_LIMITS_DEFAULT,
	type AgentLimits,
	BoxdAccount,
	BoxdDraft,
	BoxdMachine,
	type CopiedFrom,
	type ListedSnapshot,
	type MachineInput,
	type MadeBy,
	type SnapshotSave,
} from "../contract.ts";
import { MachineMake } from "../machine-make.tsx";
import { MachineSettings } from "../machine-settings.tsx";
import machinesWeb from "../web.tsx";
import { COPIES_NONE } from "./copies-stand-in.ts";
import { assertListItemsInLists } from "./list-items.ts";

const pi = ids.workspace("pi");
const box = ids.thing("b1", BoxdMachine);
const acc = ids.thing("a1", BoxdAccount);
const NO_ROUTE = { value: undefined, inner: [], go: () => {}, replace: () => {} };

let page: PageStandIns | undefined;
afterEach(async () => {
	try {
		if (page !== undefined) assertListItemsInLists();
	} finally {
		await page?.close(context);
	}
	page = undefined;
});

/** The element `selector` finds, once there. */
function found<E extends Element = Element>(selector: string): Promise<E> {
	return waitFor(() => {
		const element = document.querySelector<E>(selector);
		assert.ok(element !== null, selector);
		return element;
	});
}

async function type(on: PageStandIns, selector: string, text: string): Promise<void> {
	const field = await waitFor(() => {
		const found = document.querySelector<HTMLInputElement>(selector);
		assert.ok(found !== null, selector);
		return found;
	});
	await on.user.clear(field);
	if (text !== "") await on.user.type(field, text);
}

const SNAPSHOTS: ListedSnapshot[] = [
	{
		name: "base",
		status: "ready",
		sizeBytes: 9_600_000_000,
		createdAt: Date.UTC(2026, 11, 20),
		storage: "local",
		mine: true,
	},
	{
		name: "theirs",
		status: "ready",
		sizeBytes: 300_000_000,
		createdAt: Date.UTC(2026, 11, 1),
		storage: "archived",
		mine: false,
	},
];

type MachineOptions = {
	readonly origin?: "created" | "attached";
	readonly madeBy?: MadeBy | null;
	readonly copied?: CopiedFrom | null;
	readonly snapshot?: SnapshotSave | null;
};

async function machineSettings(options: MachineOptions = {}) {
	const forks: unknown[] = [];
	const saves: string[] = [];
	const on = await pageStandIns(
		{
			builtIns: ["things", "preferences", "environments", "transcript"],
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Pi",
				things: [{ thing: box, kind: BoxdMachine.name, name: "Build box", ticks: ["read", "use", "edit"] }],
			},
			facets: [{ name: "boxd.machines", facet: machinesWeb }],
			serve: [
				standIn(BoxdMachine, () => ({
					status: constant("ready" as const),
					account: () => constant("a1"),
					origin: () => constant(options.origin ?? "created"),
					boxd: () => constant({ id: "id-1", name: "pi-roam-abc", region: "fra", status: "running" }),
					settings: () => constant(null),
					phase: () => constant("ready" as const),
					problem: () => constant(null),
					refresh: async () => null,
					hibernate: async () => null,
					retryCreate: async () => null,
					deleteOnBoxd: async () => null,
					...COPIES_NONE,
					madeBy: () => constant(options.madeBy ?? null),
					copiedFrom: () => constant(options.copied ?? null),
					snapshot: () => constant(options.snapshot ?? null),
					fork: async (request) => {
						forks.push(request);
						return { machine: "b2", name: "pi-roam-def", phase: "creating", problem: "" };
					},
					saveSnapshot: async ({ name }) => {
						saves.push(name);
						return null;
					},
				})),
			],
		},
		context,
	);
	page = on;
	Element.prototype.getAnimations = () => [];
	function Settings() {
		const hold = useThing(BoxdMachine, pi, box, []);
		return hold.kind === "ready" ? (
			<MachineSettings held={hold.held} kept={null} readOnly={false} route={NO_ROUTE} thing={box} workspace={pi} />
		) : null;
	}
	on.render(<Settings />);
	return { on, forks, saves };
}

describe("a machine's fork and snapshot", () => {
	it("asks before a fork, says what comes along, and sends one request with the delete-after asked", async () => {
		const { on, forks } = await machineSettings();
		const start = await found<HTMLButtonElement>("[data-boxd-fork-start]");
		await on.user.click(start);
		const ask = (await found("[data-boxd-fork-ask]")).textContent!;
		assert.match(ask, /Fork pi-roam-abc\?/);
		assert.match(ask, /programs running here keep running there/);
		assert.match(ask, /own public address/);
		assert.equal(document.querySelector("[data-boxd-fork-attached]"), null);
		await type(on, "[data-boxd-fork-hours]", "12");
		await on.user.click(document.querySelector("[data-boxd-fork-run]")!);
		await waitFor(() => assert.ok(document.querySelector("[data-boxd-fork-made]")));
		assert.match(document.querySelector("[data-boxd-fork-made]")!.textContent!, /Made pi-roam-def/);
		assert.equal(forks.length, 1);
		const sent = forks[0] as { request: string; attached: boolean; deleteAfterHours: number };
		assert.equal(sent.attached, false);
		assert.equal(sent.deleteAfterHours, 12);
		assert.ok(sent.request.length >= 8);
	});

	it("says a fork of a machine Pi didn't make is isolated", async () => {
		const { on, forks } = await machineSettings({ origin: "attached" });
		await on.user.click(await found<HTMLButtonElement>("[data-boxd-fork-start]"));
		await waitFor(() =>
			assert.match(document.querySelector("[data-boxd-fork-attached]")!.textContent!, /made isolated/),
		);
		await on.user.click(document.querySelector("[data-boxd-fork-run]")!);
		await waitFor(() => assert.equal(forks.length, 1));
		assert.equal((forks[0] as { attached: boolean }).attached, true);
	});

	it("shows an agent's machine with its session, and a copy with what still listens", async () => {
		await machineSettings({
			madeBy: { kind: "agent", session: "s1" },
			copied: {
				kind: "fork",
				name: "pi-roam-src",
				listening: [
					{ port: 3000, loopback: false },
					{ port: 9000, loopback: true },
				],
				hibernateAfterMinutes: 10,
				deleteAfterHours: 2,
				closed: false,
			},
		});
		await waitFor(() => assert.ok(document.querySelector("[data-boxd-made-by='agent']")));
		assert.match(document.querySelector("[data-boxd-made-by='agent']")!.textContent!, /Made by an agent in/);
		assert.ok(document.querySelector("[data-boxd-made-by='agent'] a[href]"));
		assert.equal(
			document.querySelector("[data-boxd-copied-settings]")!.textContent,
			"hibernates after 10 min without use · boxd deletes it 2 h after it was made",
		);
		assert.match(document.querySelector("[data-boxd-copied='fork']")!.textContent!, /A fork of pi-roam-src/);
		assert.equal(
			document.querySelector("[data-boxd-copied-listening]")!.getAttribute("data-boxd-copied-listening"),
			"3000",
		);
	});

	it("says an app in a copy on 127.0.0.1 only listens, not that nothing does", async () => {
		await machineSettings({
			copied: {
				kind: "fork",
				name: "pi-roam-src",
				listening: [{ port: 5173, loopback: true }],
				hibernateAfterMinutes: 30,
				deleteAfterHours: null,
				closed: false,
			},
		});
		await waitFor(() => assert.ok(document.querySelector("[data-boxd-copied-nothing]")));
		assert.match(document.querySelector("[data-boxd-copied-nothing]")!.textContent!, /127\.0\.0\.1 only: 5173/);
	});

	it("says what a snapshot holds, and shows its progress in seconds", async () => {
		const { saves } = await machineSettings({
			snapshot: { name: "base", status: "saving", at: Date.now() - 4_000, problem: null },
		});
		await waitFor(() => assert.ok(document.querySelector("[data-boxd-snapshot-save]")));
		assert.match(document.querySelector("[data-boxd-snapshot-save]")!.textContent!, /secrets included/);
		assert.match(
			document.querySelector("[data-boxd-snapshot-status='saving']")!.textContent!,
			/Saving snapshot base… [4-9] s/,
		);
		assert.equal(
			document.querySelector<HTMLButtonElement>("[data-boxd-snapshot-run]")!.disabled,
			true,
			"one at a time",
		);
		await page!.close(context);
		page = undefined;
		const next = await machineSettings({ snapshot: { name: "base", status: "ready", at: 1, problem: null } });
		await waitFor(() => assert.ok(document.querySelector("[data-boxd-snapshot-status='ready']")));
		await type(next.on, "[data-boxd-snapshot-name]", "my-snap");
		await next.on.user.click(document.querySelector("[data-boxd-snapshot-run]")!);
		await waitFor(() => assert.deepEqual(next.saves, ["my-snap"]));
		assert.deepEqual(saves, []);
	});
});

describe("the make form's snapshot choice", () => {
	it("lists the org's snapshots with size and date, and is ready with the one picked", async () => {
		const states: MakeState<MachineInput>[] = [];
		const on = await pageStandIns(
			{
				builtIns: ["things", "transcript"],
				tree: {
					workspace: pi,
					kind: ids.kind("pi.things.pi"),
					name: "Pi",
					things: [{ thing: acc, kind: BoxdAccount.name, name: "boxd", ticks: ["read", "edit"] }],
				},
				facets: [{ name: "boxd.machines", facet: machinesWeb }],
				serve: [
					{
						serve: (host) =>
							host.serve(
								BoxdDraft,
								() => ({
									stageKey: async () => "h",
									test: async () => ({ ok: true, steps: [] }),
									machines: async () => [],
									snapshots: async () => SNAPSHOTS,
								}),
								{ admit: () => constant(allow({})) },
							),
					},
				],
			},
			context,
		);
		page = on;
		Element.prototype.getAnimations = () => [];
		on.render(<MachineMake blocked={false} onState={(state) => void states.push(state)} workspace={pi} />);
		await on.user.click(await found("[data-boxd-mode-option='snapshot']"));
		const load = await waitFor(() => {
			const button = document.querySelector<HTMLButtonElement>("[data-boxd-load-snapshots]")!;
			assert.equal(button.disabled, false);
			return button;
		});
		await on.user.click(load);
		await waitFor(() => assert.ok(document.querySelector("[data-boxd-pick-snapshot='base']")));
		const text = document.querySelector("[data-boxd-snapshots-pick]")!.textContent!;
		assert.match(text, /base · 9\.6 GB/);
		assert.match(text, /theirs · 300 MB · .*archived/);
		assert.match(document.querySelector("[data-boxd-from-snapshot]")!.textContent!, /secrets included/);
		await on.user.click(document.querySelector("[data-boxd-pick-snapshot='base']")!);
		await waitFor(() => assert.equal(states.at(-1)?.kind, "ready"));
		const ready = states.at(-1) as Extract<MakeState<MachineInput>, { kind: "ready" }>;
		assert.deepEqual(ready.input, { kind: "snapshot", account: acc, snapshot: "base", hibernateAfterMinutes: 30 });
	});
});

describe("a connection's agents and snapshots", () => {
	async function accountSettings(ticks: string[]) {
		const set: AgentLimits[] = [];
		const deleted: string[] = [];
		const on = await pageStandIns(
			{
				builtIns: ["things", "preferences", "transcript"],
				tree: {
					workspace: pi,
					kind: ids.kind("pi.things.pi"),
					name: "Pi",
					things: [{ thing: acc, kind: BoxdAccount.name, name: "boxd", ticks }],
				},
				facets: [{ name: "boxd.machines", facet: machinesWeb }],
				serve: [
					standIn(BoxdAccount, () => ({
						org: () => constant("acme"),
						region: () => constant("nyc"),
						keySavedAt: () => constant(1),
						problem: () => constant(null),
						agents: () => constant(AGENT_LIMITS_DEFAULT),
						setKey: async () => null,
						setPlace: async () => null,
						test: async () => ({ ok: true, steps: [] }),
						setAgents: async (limits) => {
							set.push(limits);
							return null;
						},
						agentMachines: async () => [],
						snapshots: async () => SNAPSHOTS,
						deleteSnapshot: async ({ name }) => {
							deleted.push(name);
							return null;
						},
					})),
					{
						serve: (host) =>
							host.serve(
								BoxdDraft,
								() => ({
									stageKey: async () => "h",
									test: async () => ({ ok: true, steps: [] }),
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
		Element.prototype.getAnimations = () => [];
		function Settings() {
			const hold = useThing(BoxdAccount, pi, acc, []);
			return hold.kind === "ready" ? (
				<AccountSettings
					held={hold.held}
					kept={null}
					readOnly={false}
					route={NO_ROUTE}
					thing={acc}
					workspace={pi}
				/>
			) : null;
		}
		on.render(<Settings />);
		return { on, set, deleted };
	}

	it("lets agents create machines only once switched on, within the limits shown", async () => {
		const { on, set } = await accountSettings(["read", "edit"]);
		await waitFor(() => assert.ok(document.querySelector("[data-boxd-agents]")));
		const text = document.querySelector("[data-boxd-agents]")!.textContent!;
		assert.match(text, /always isolated and always hibernate/);
		assert.equal(document.querySelector<HTMLInputElement>("[data-boxd-agents-max]")!.value, "3");
		assert.equal(document.querySelector<HTMLInputElement>("[data-boxd-agents-hours]")!.value, "24");
		assert.equal(document.querySelector<HTMLInputElement>("[data-boxd-agents-snapshots]")!.value, "3");
		// An edit not saved yet: the switch saves the switch alone.
		await type(on, "[data-boxd-agents-max]", "9");
		const toggle = document.querySelector<HTMLElement>("[data-boxd-agents] [role='switch']")!;
		assert.equal(toggle.closest("li")?.parentElement?.tagName, "UL", "the switch's row sits in a RowList");
		assert.equal(toggle.getAttribute("aria-checked"), "false", "off by default");
		await on.user.click(toggle);
		await waitFor(() => assert.equal(set.length, 1));
		assert.deepEqual(set[0], { on: true, max: 3, size: "2x8", deleteAfterHours: 24, maxSnapshots: 3 });
	});

	it("deletes only a snapshot this Pi saved, after its name is typed, with Delete snapshots", async () => {
		const { on, deleted } = await accountSettings(["read", "edit", "removeSnapshot"]);
		await on.user.click(await found("[data-boxd-snapshots] [data-boxd-load-snapshots]"));
		await waitFor(() => assert.ok(document.querySelector("[data-boxd-snapshot='base']")));
		assert.equal(document.querySelector("[data-boxd-snapshot='theirs'] [data-boxd-snapshot-delete]"), null);
		await on.user.click(document.querySelector("[data-boxd-snapshot='base'] [data-boxd-snapshot-delete]")!);
		const run = () => document.querySelector<HTMLButtonElement>("[data-boxd-snapshot-delete-run]")!;
		await type(on, "[data-boxd-snapshot-delete-name]", "bas");
		assert.equal(run().disabled, true);
		await type(on, "[data-boxd-snapshot-delete-name]", "base");
		await waitFor(() => assert.equal(run().disabled, false));
		await on.user.click(run());
		await waitFor(() => assert.deepEqual(deleted, ["base"]));
	});

	it("offers no snapshot delete without Delete snapshots", async () => {
		const { on } = await accountSettings(["read", "edit"]);
		await on.user.click(await found("[data-boxd-snapshots] [data-boxd-load-snapshots]"));
		await waitFor(() => assert.ok(document.querySelector("[data-boxd-snapshot='base']")));
		assert.equal(document.querySelector("[data-boxd-snapshot-delete]"), null);
	});
});
