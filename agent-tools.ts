// The agents' machine tools (`boxd__machines__machine__list`, `__create`, `__fork`, `__snapshot`, behind code mode),
// given while the session holds a boxd machine. Each acts with the machine the calling conversation works on: its
// connection's limits for agents decide (off until a person switches them on, `access.ts`), checked on the server at
// the call. There is no delete tool. A make is idempotent per call (its request is the call's id, and its answer is
// kept for the call's reruns), so a rerun after a restart, or an answer that was lost, never makes a second machine.

import {
	agentTool,
	type Context,
	described,
	forbidden,
	int,
	invalid,
	type JsonValue,
	obj,
	opt,
	str,
	until,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { conversationKey, type Location } from "@earendil-works/pi-roam/v1/harness";
import type { PromptSection, ToolExecutionApi } from "@earendil-works/pi-roam/v1/worker";
import { defineTool, type HarnessTool, type HeldThing } from "@earendil-works/pi-roam/v1/worker/harness";
import { AgentView, BoxdMachine, MachineSize, MadeMachine, SnapshotName } from "./contract.ts";
import { machinesPlugin } from "./plugin.ts";

/** The boxd machines a session holds. */
export type HeldMachines = readonly HeldThing<typeof BoxdMachine>[];

/** Where a conversation works now (`OpenHarness.location`); none when it works nowhere. */
export type LocationOf = (
	conversation: ReturnType<typeof conversationKey>,
	context: Context,
) => Promise<Location | undefined>;

/** The tools' namespace line. */
export const MACHINES_DESCRIPTION =
	"boxd machines: make machines (new, a fork, a snapshot) with the connection of the boxd machine you work on.";

export const LIST_TOOL = agentTool(BoxdMachine.name, "list");
export const CREATE_TOOL = agentTool(BoxdMachine.name, "create");
export const FORK_TOOL = agentTool(BoxdMachine.name, "fork");
export const SNAPSHOT_TOOL = agentTool(BoxdMachine.name, "snapshot");

/**
 * The agents' how-to for boxd machines they make: one constant text, sent while the session holds a boxd machine.
 * Moving the conversation and starting a subagent go through Pi's own tools, which take a machine thing's id.
 */
export const MACHINES_SECTION: PromptSection = { key: "boxd-machines", render: () => MACHINES_TEXT };

/** The text of `MACHINES_SECTION`. */
export const MACHINES_TEXT = [
	"boxd machines you make: when a person switched on Agents can create machines on the boxd connection, you may make",
	`machines with the connection of the boxd machine you work on, from a codemode script: await tools.${CREATE_TOOL}({})`,
	`for a new one, await tools.${FORK_TOOL}({}) for a copy of the one you work on (its memory, files and running`,
	`programs), await tools.${SNAPSHOT_TOOL}({ name }) to save a snapshot of it. await tools.${LIST_TOOL}({}) says`,
	"whether you may, the limits, and what agents made. A make answers { machine, name, phase, problem } once it is ready:",
	"machine is the new machine thing's id. To work there yourself, call",
	'await tools.pi__sessions__session__configure({ location: { folder: "<a folder path on it>", machine })',
	"(a fork has the same folders as the machine you work on now). To give a subagent work there, call",
	'await tools.pi__subagents__tools__spawn({ name, task, location: { folder: "<path>", machine } }).',
	"You can't delete machines. When you are over the limit, say so to the person and keep working on a machine you",
	"made; a person deletes machines in the machine's Settings.",
].join(" ");

/** The four tools over the held machines, acting with the machine the calling conversation works on. */
export function machineTools(things: HeldMachines, locationOf: LocationOf): readonly HarnessTool[] {
	return [
		listTool(things, locationOf),
		createTool(things, locationOf),
		forkTool(things, locationOf),
		snapshotTool(things, locationOf),
	];
}

function listTool(things: HeldMachines, locationOf: LocationOf) {
	return defineTool({
		name: LIST_TOOL,
		description:
			"What agents may make with the boxd connection of the machine you work on: { on, max, size, deleteAfterHours, " +
			"made: [{ machine, name, session }], snapshots: [{ name, status, createdAt }] }. made counts against max while " +
			"the machines exist; snapshots are the ones this Pi saved.",
		parameters: obj({}),
		structuredOutputSchema: AgentView,
		replay: "safe",
		execute: async (_args, api, context) => {
			const agents = await callOf(things, LIST_TOOL, api, locationOf, context);
			const view = await agents.agentList(context);
			const text = view.on
				? `Agents may make machines here: ${view.made.length} of ${view.max} exist, at most ${view.size}.`
				: "Agents may not make machines with this connection: a person switches it on in its Settings.";
			return { output: [{ type: "text" as const, text }], structuredOutput: view };
		},
	});
}

const MADE_TEXT =
	"Answers { machine, name, phase, problem } once the machine is ready (phase ready) or failed. Within the " +
	"connection's limits for agents, else refused with what to do.";

function createTool(things: HeldMachines, locationOf: LocationOf) {
	return defineTool({
		name: CREATE_TOOL,
		description: `Create a new, empty boxd machine with the connection of the machine you work on: isolated, hibernating when idle. ${MADE_TEXT}`,
		parameters: obj({
			size: opt(described(MachineSize, "1x4, 2x8, 4x16 or 8x32 (vCPU x GB); the connection's largest by default.")),
			hibernateAfterMinutes: opt(described(int({ min: 1, max: 10_080 }), "Idle minutes before it hibernates (30).")),
		}),
		structuredOutputSchema: MadeMachine,
		replay: "safe",
		execute: async (args, api, context) =>
			madeAnswer(
				await once(api, context, async () => {
					const agents = await callOf(things, CREATE_TOOL, api, locationOf, context);
					return agents.agentCreate({ request: requestOf(api), ...args }, context);
				}),
			),
	});
}

function forkTool(things: HeldMachines, locationOf: LocationOf) {
	return defineTool({
		name: FORK_TOOL,
		description: `Fork the boxd machine you work on: a new machine with its memory, files and running programs. ${MADE_TEXT}`,
		parameters: obj({}),
		structuredOutputSchema: MadeMachine,
		replay: "safe",
		execute: async (_args, api, context) =>
			madeAnswer(
				await once(api, context, async () => {
					const agents = await callOf(things, FORK_TOOL, api, locationOf, context);
					return agents.agentFork({ request: requestOf(api) }, context);
				}),
			),
	});
}

function snapshotTool(things: HeldMachines, locationOf: LocationOf) {
	return defineTool({
		name: SNAPSHOT_TOOL,
		description:
			"Save a snapshot of the boxd machine you work on under a new `name` (letters, digits, . _ -), and wait until " +
			"it is ready: { name, status }. It holds the machine's memory and files, secrets included.",
		parameters: obj({ name: SnapshotName }),
		structuredOutputSchema: obj({ name: str(), status: str() }),
		replay: "safe",
		execute: async ({ name }, api, context) => {
			const saved = await once(api, context, async () => {
				const agents = await callOf(things, SNAPSHOT_TOOL, api, locationOf, context);
				return agents.agentSnapshot({ name }, context);
			});
			const text = `Snapshot ${saved.name}: ${saved.status}.`;
			return { output: [{ type: "text" as const, text }], structuredOutput: saved };
		},
	});
}

/** A make's answer, with the next step in its text. */
function madeAnswer(made: MadeMachine) {
	const text =
		made.phase === "ready"
			? `Made ${made.name} (machine ${made.machine}). Work there with pi__sessions__session__configure({ location: { folder, machine: "${made.machine}" } }), or give a subagent work there with pi__subagents__tools__spawn({ ..., location: { folder, machine: "${made.machine}" } }).`
			: `Machine ${made.machine} (${made.name}) is ${made.phase}${made.problem === "" ? "" : `: ${made.problem}`}.`;
	return { output: [{ type: "text" as const, text }], structuredOutput: made };
}

/** The held machine the conversation works on, its agents' members granted now. */
async function callOf(
	things: HeldMachines,
	tool: string,
	api: ToolExecutionApi,
	locationOf: LocationOf,
	context: Context,
) {
	const location = await locationOf(conversationKey(api.conversationId), context);
	const held = location === undefined ? undefined : things.find((one) => one.thing === location.machine);
	if (held === undefined)
		throw invalid("args", `boxd: ${tool} acts with the boxd machine you work on, and you work on none`);
	if (held.ref.state.value.kind === "loading")
		await until(held.ref.state, (now) => now.kind !== "loading", context).catch(() =>
			context.abortSignal?.throwIfAborted(),
		);
	const agents = held.ref.state.value.kind === "live" ? withTicks(held.ref, "agents") : undefined;
	if (agents === undefined) throw forbidden(`boxd: ${tool}: the agents' machine tools are not given on this machine`);
	return agents;
}

/** The call's request id: the same for its reruns, so a make reruns as the same make. */
function requestOf(api: ToolExecutionApi): string {
	return `${api.conversationId}:${api.callId}`;
}

/** The memo keeping a make's answer for the call's reruns. */
const ANSWER = machinesPlugin.id("answer");

async function once<T extends JsonValue>(api: ToolExecutionApi, context: Context, write: () => Promise<T>): Promise<T> {
	const kept = await api.memo<T>(ANSWER, context);
	if (kept !== undefined) return kept;
	return api.memo(ANSWER, await write(), context);
}
