// The live tests' world: a real Pi Roam server (`testServer`) with this plugin (from `BOXD_PI_ROAM_PLUGIN_DIR`, an
// install of the packed package, else this folder), the machine's owner, and what the cases do there as the owner:
// stage the key and test it through the draft, make a connection and machines, wait on a machine's phase, reach a
// machine as Files does, and start a session (a worker in the test's process) working on a machine.

import { fileURLToPath } from "node:url";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type FolderPath,
	type PiRoamPrincipal,
	until,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { type ExecutionEnv, makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { MachineConnections, type MachineHost, reachMachine } from "@earendil-works/pi-roam/v1/server/environments";
import {
	builtInPlugin,
	ids,
	owner as machineOwner,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import {
	type AccountInput,
	BoxdAccount,
	type BoxdAccountId,
	BoxdDraft,
	BoxdMachine,
	type BoxdMachineId,
	type MachineInput,
	type TestResult,
} from "../../contract.ts";

/** The plugin under test: an install of the packed package when given, else this folder. */
export const PLUGIN = process.env.BOXD_PI_ROAM_PLUGIN_DIR || fileURLToPath(new URL("../../", import.meta.url));

/** The built-in machines plugin, whose worker facet gives the session an environment on the machine. */
const ENVIRONMENTS = builtInPlugin("environments");

/** The built-in coding tools (read, write, edit, bash), whose worker facet gives the agent its tools. */
const TOOLS = builtInPlugin("tools");

/** The owner's principal. */
type Owner = Extract<PiRoamPrincipal, { kind: "person" }>;

/** The world: see the file's head. */
export type LiveWorld = {
	t: TestServer;
	readonly owner: Owner;
	/** Pi's root workspace, where the connection and machines live. */
	pi: WorkspaceId;
	/** Runs `fn` as the owner. */
	asOwner<T>(fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T>;
	/** Stages `key` and tests it with `org` and `region`, as the owner's make draft does. */
	testKey(key: string, org: string, region: string): Promise<{ readonly handle: string; readonly result: TestResult }>;
	makeAccount(name: string, input: AccountInput): Promise<BoxdAccountId>;
	makeMachine(name: string, input: MachineInput): Promise<BoxdMachineId>;
	/** Waits until machine `machine`'s phase is `phase`, as the owner sees it. */
	phaseIs(machine: BoxdMachineId, phase: string): Promise<void>;
	/** Machine `machine`'s host as Files reaches it. */
	reach(machine: BoxdMachineId): Promise<MachineHost>;
	/** A session working on `machine` in `folder`, its worker in this process. */
	session(machine: BoxdMachineId, folder: FolderPath): Promise<TestHarness>;
	/** Restarts the server on its data. */
	restart(): Promise<void>;
	close(): Promise<void>;
};

/** Starts the world. */
export async function liveWorld(): Promise<LiveWorld> {
	const t = await testServer({ plugins: [PLUGIN, TEST_MODEL_PROVIDER] }, context);
	const people = await machineOwner(t, context);
	const owner: Owner = { kind: "person", person: people.person, name: people.name };
	const harnesses: TestHarness[] = [];
	const world: LiveWorld = {
		t,
		owner,
		pi: await t.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context),
		asOwner: (fn) => world.t.host.root(fn, context, { principal: owner }),
		testKey: (key, org, region) =>
			world.asOwner(async (ctx) => {
				const draft = await ctx.get(BoxdDraft, { workspace: world.pi, account: "" });
				const handle = await draft.stageKey({ key }, ctx);
				return { handle, result: await draft.test({ key: handle, org, region }, ctx) };
			}),
		makeAccount: (name, input) =>
			world.t.host.root(async (ctx) => {
				const things = await ctx.get(Things, {});
				const by = { kind: "person", person: owner.person } as const;
				return (await makeThing(things, BoxdAccount, { workspace: world.pi, name, input, by }, ctx)).thing;
			}, context),
		makeMachine: (name, input) =>
			world.t.host.root(async (ctx) => {
				const things = await ctx.get(Things, {});
				const by = { kind: "person", person: owner.person } as const;
				return (await makeThing(things, BoxdMachine, { workspace: world.pi, name, input, by }, ctx)).thing;
			}, context),
		phaseIs: (machine, phase) =>
			world.asOwner(async (ctx) => {
				const ref = await ctx.get(BoxdMachine.contract, { workspace: world.pi, thing: machine });
				await until(ref.phase!, (now) => now === phase, within(`the machine ${phase}`, ctx));
			}),
		reach: async (machine) => {
			const keep = (await world.t.host.registry(MachineConnections, context)).value;
			const host = await world.t.host.root(
				async (root) => reachMachine(await root.get(Things, {}), keep, world.pi, machine, root),
				context,
			);
			if (host === undefined) throw new Error("the machine can't be reached");
			return host;
		},
		session: async (machine, folder) => {
			const h = await testHarness(
				world.t,
				{ plugins: [PLUGIN, ENVIRONMENTS, TOOLS], location: { machine, folder } },
				context,
			);
			harnesses.push(h);
			return h;
		},
		restart: async () => {
			world.t = await world.t.restart(context);
			world.pi = await world.t.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
		},
		close: async () => {
			try {
				for (const h of harnesses) await h.close(context).catch(() => undefined);
			} finally {
				await world.t.close(context);
			}
		},
	};
	return world;
}

/** What `command` printed on `env` and its exit code. */
export async function run(env: ExecutionEnv, command: string): Promise<{ code: number; output: string }> {
	let output = "";
	const onOutput = (chunk: string) => {
		output += chunk;
	};
	const ran = await env.exec(command, { onOutput }, context);
	if (!ran.ok) throw new Error(ran.error.message);
	return { code: ran.value.exitCode, output };
}

export { ids };
