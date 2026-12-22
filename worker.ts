// The plugin on a session's worker: the boxd machine kind with its `MachineEnvs` entry. The worker never holds the
// boxd API key: each connection asks the server for the machine's target (`BoxdTargets`, admitted for the session's
// agent with Work there) and runs through the server's relay, which opens the stream to the machine.

import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import {
	Connection,
	chord,
	connectionFetch,
	openProcess,
	type PromptSection,
	RemoteExecutionEnv,
	remoteUploadsDir,
} from "@earendil-works/pi-roam/v1/worker";
import { MachineEnvs } from "@earendil-works/pi-roam/v1/worker/environments";
import { SessionHarness, thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { type LocationOf, MACHINES_DESCRIPTION, MACHINES_SECTION, machineTools } from "./agent-tools.ts";
import { BoxdMachine, type BoxdMachineId, BoxdTargets } from "./contract.ts";
import { machinesPlugin } from "./plugin.ts";
import { WorkerConnections } from "./worker-connections.ts";

/**
 * The agents' how-to for a preview on a boxd machine: one constant text (so the provider's cache keeps it), sent while
 * the session holds a boxd machine. It names what agents tripped over in real runs (an HTML widget made instead), and
 * keeps the preview private unless the person asked for a public link.
 */
export const PREVIEW_SECTION: PromptSection = {
	key: "boxd-preview",
	render: () => PREVIEW_TEXT,
};

/** The text of `PREVIEW_SECTION`. */
export const PREVIEW_TEXT = [
	"Previews on boxd machines: to show the person an app running on a boxd machine, open a preview (not an HTML",
	"widget). Start the app on 127.0.0.1 (a Vite dev server needs no extra settings), then open it from a",
	"codemode script: await tools.pi__ports__forwards__open({ port, name }), name being the app's short name. Pi shows it",
	"in the Preview panel beside the chat, private to the person: tell them, in a plain short sentence, that it opened",
	"in the panel. Pass public: true only when the person asked for a public link: the panel then asks them to confirm,",
	'and a public link reaches the app on 0.0.0.0 only (a Vite dev server also needs server.allowedHosts: [".boxd.sh"]).',
	"A machine previews one port at a time; await tools.pi__ports__forwards__close({ port }) ends it.",
].join(" ");

export default defineFacet((host) => {
	// While the session holds a boxd machine: how its agents show the person an app running there, and the machine
	// tools (they read where the conversation works from the open harness, a registry of a host-lifetime part).
	contribute(host, machinesPlugin.id("agent-part"), (part) => {
		const harness = part.registry(SessionHarness);
		const locationOf: LocationOf = async (conversation, context) => harness.value?.location(conversation, context);
		thingHarness(part, BoxdMachine, (things) =>
			things.length === 0
				? { prompt: [] }
				: {
						description: MACHINES_DESCRIPTION,
						prompt: [PREVIEW_SECTION, MACHINES_SECTION],
						tools: machineTools(things, locationOf),
					},
		);
	});
	contribute(host, machinesPlugin.id("envs"), (part) => {
		const connections = part.open(
			async () =>
				new WorkerConnections({
					lookup: (machine, workspace, context) =>
						chord(async (ctx) => (await ctx.get(BoxdTargets, { workspace, machine })).target(ctx), context),
					Connection,
					RemoteExecutionEnv,
					openProcess,
					connectionFetch,
				}),
			(opened) => opened.close(),
		);
		part.contribute(MachineEnvs, [
			{
				kind: BoxdMachine.name,
				// The machine part asks a kind's entry only for machines of its kind.
				env: (machine, workspace, location, context) =>
					connections.value.env(machine as BoxdMachineId, workspace, location, context),
				process: (machine, workspace, location, options, context) =>
					connections.value.process(machine as BoxdMachineId, workspace, location, options, context),
				fetch: (machine, workspace, input, init, context) =>
					connections.value.fetch(machine as BoxdMachineId, workspace, input, init, context),
				uploads: async (machine, workspace, context) =>
					remoteUploadsDir(await connections.value.info(machine as BoxdMachineId, workspace, context)),
			},
		]);
	});
});
