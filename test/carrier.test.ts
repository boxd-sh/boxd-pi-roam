// The preview as Pi's port forwards see it: the carrier this plugin gives the boxd machine kind (`ForwardCarriers`),
// driven as the ports plugin drives it, with Pi's ports plugin loaded beside. It reads a machine's one forward (its main
// address), follows its changes long after the plugin started (a real run found the follow failing once the plugin's
// own context had settled), opens private for an agent (`public: false`, the address alone, no key), asks the person
// when an agent says `public`, lets a person in Settings make it public or private, and closes.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import type { MachineForwards } from "@earendil-works/pi-roam/v1/ports";
import { ForwardCarriers } from "@earendil-works/pi-roam/v1/server/ports";
import { within } from "@earendil-works/pi-roam/v1/testing";
import { BoxdAccount, type BoxdAccountId, BoxdDraft, BoxdMachine, type BoxdMachineId } from "../contract.ts";
import { GATE_PORT } from "../gate.ts";
import { FakeBoxd } from "./fake-boxd.ts";
import { fakeGates } from "./fake-gate.ts";
import { type KindWorld, kindWorld } from "./kind-world.ts";

let world: KindWorld;
let boxd: FakeBoxd;
beforeEach(async () => {
	boxd = new FakeBoxd();
	boxd.onExec = fakeGates(boxd, () => ({
		exitCode: 0,
		stdout: "LISTEN 0 511 0.0.0.0:5173 0.0.0.0:*",
		stderr: "",
	})).onExec;
	world = await kindWorld(boxd, ["ports"]);
});
afterEach(() => world.close());

/** A created, ready machine thing. */
async function machine(): Promise<BoxdMachineId> {
	const { k, ann } = world;
	const key = await k.host.root(
		async (ctx) =>
			(await ctx.get(BoxdDraft, { workspace: k.pi, account: "" })).stageKey({ key: "test-key-0123456789" }, ctx),
		context,
		{ principal: ann },
	);
	const by = { kind: "person", person: ann.person } as const;
	const account = (await k.things.make(
		{ kind: BoxdAccount.name, name: "boxd", workspace: k.pi, input: { key, org: "", region: "" }, by },
		context,
	)) as BoxdAccountId;
	const thing = (await k.things.make(
		{
			kind: BoxdMachine.name,
			name: "box",
			workspace: k.pi,
			input: { kind: "create", account, settings: { size: "1x4", hibernateAfterMinutes: 10 } },
			by,
		},
		context,
	)) as BoxdMachineId;
	await k.host.root(
		async (ctx) => {
			const ref = await ctx.get(BoxdMachine.contract, { workspace: k.pi, thing });
			await until(ref.phase!, (now) => now === "ready", within("ready", ctx));
		},
		context,
		{ principal: ann },
	);
	return thing;
}

/** The boxd machine kind's carrier, as the ports plugin finds it. */
async function carrier() {
	const table = await world.k.host.registry(ForwardCarriers, context);
	const found = await until(table, (now) => now.has(BoxdMachine.name), within("the carrier", context));
	return found.get(BoxdMachine.name)!.value;
}

const AGENT = { kind: "agent", session: "s-1", conversation: "c-1" } as never;

describe("the boxd machine's forward carrier", () => {
	it("follows a machine's preview after the plugin settled, opens it private for an agent, and closes it", async () => {
		const box = await machine();
		const forwards = await carrier();
		// Long after the plugin's start: its own context must still serve a new follow.
		await new Promise((r) => setTimeout(r, 200));
		const seen: MachineForwards[] = [];
		const attachment = await forwards.follow(
			box as string as MachineId,
			{
				advance: async (call: { kind: string; value?: unknown }) => {
					if (call.kind === "value") seen.push(call.value as MachineForwards);
				},
			} as never,
			context,
		);
		assert.deepEqual((attachment.value as MachineForwards).forwards, []);
		assert.equal((attachment.value as MachineForwards).status.kind, "ready");
		const opened = await forwards.open(
			box as string as MachineId,
			{ port: 5173, name: "Shop", public: true, opened: AGENT },
			context,
		);
		assert.equal(opened.forward, "main");
		assert.equal(opened.name, "Shop");
		assert.equal(opened.public, false, "an agent's public only asks the person");
		assert.equal(opened.publicUrl, null);
		assert.match(opened.url ?? "", /^https:\/\/[^/#]+$/, "the address alone, never the key");
		const id = [...boxd.machines.keys()].at(-1)!;
		assert.equal(boxd.routes.get(id)?.port, GATE_PORT);
		const read = await forwards.read(box as string as MachineId, context);
		assert.deepEqual(
			read.forwards.map((one) => one.port),
			[5173],
		);
		for (let i = 0; i < 100 && !seen.some((now) => now.forwards.length === 1); i++)
			await new Promise((r) => setTimeout(r, 20));
		assert.ok(
			seen.some((now) => now.forwards.length === 1),
			"the follow told the open",
		);
		// Pi's Settings, a person's choice.
		const made = await forwards.setPublic(
			box as string as MachineId,
			{ forward: "main" as never, public: true },
			context,
		);
		assert.deepEqual([made.public, made.publicUrl], [true, made.url]);
		assert.equal(boxd.routes.get(id)?.port, 5173);
		const back = await forwards.setPublic(
			box as string as MachineId,
			{ forward: "main" as never, public: false },
			context,
		);
		assert.deepEqual([back.public, back.publicUrl], [false, null]);
		assert.equal(boxd.routes.get(id)?.port, GATE_PORT);
		await forwards.close(box as string as MachineId, "main" as never, context);
		assert.deepEqual((await forwards.read(box as string as MachineId, context)).forwards, []);
		attachment.detach();
	});
});
