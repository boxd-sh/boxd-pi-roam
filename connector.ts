// The boxd machine kind's connector on the server (`MachineHosts`): the keeper's one connection per machine. Its
// stream opens through `BoxdAccess` (which wakes the machine and checks the daemon), so every channel opens in one
// place and its outcome becomes the machine's last problem. The connect waits for the daemon's `hello`, so a machine
// that can't be reached now is unavailable. Its HTTP requests go through `pi-env http` on the same connection.
//
// Its kept terminals are the machine's own (`ownTerminals`): a fork of a machine, or a machine made from a snapshot of
// one, runs on with the source's kept terminals in its memory, under the same ids. Pi tells terminals apart by those
// ids alone, so a copy that listed them would offer the source's terminals in its Settings, and their Kill would end
// them on the source. Each scope Pi asks for is kept apart per boxd machine id: a copy, whose id is its own, lists
// and reaches only the terminals opened on it; the source's run on there, unlisted, until someone ends them there.

import { BACKGROUND_CONTEXT, type Context, type FolderPath, type Reference } from "@earendil-works/pi-roam/v1";
import {
	Connection,
	connectionFetch,
	placedFolder,
	RemoteExecutionEnv,
	remoteUploadsDir,
} from "@earendil-works/pi-roam/v1/server";
import {
	type KeptTerminals,
	keptTerminals,
	type MachineConnection,
	type MachineConnector,
	type MachinePlatform,
} from "@earendil-works/pi-roam/v1/server/environments";
import type { BoxdAccess } from "./access.ts";
import { BoxdMachine, type BoxdMachineId } from "./contract.ts";
import { filesOf } from "./files-id.ts";
import { relayed } from "./relayed.ts";

/** Where a machine's host starts: the whole machine (Files places every path itself). */
const ROOT = "/";

/** The boxd machine kind's connector, its streams opened through `access`. */
export function boxdConnector(access: Reference<typeof BoxdAccess>): MachineConnector {
	return {
		kind: BoxdMachine.name,
		// The keeper calls a kind's connector only for things of its kind.
		connect: (machine, context) => connectMachine(access, machine as BoxdMachineId, context),
	};
}

/** Machine `machine`'s connection: its host, ready to use, and its end. */
async function connectMachine(
	access: Reference<typeof BoxdAccess>,
	machine: BoxdMachineId,
	context: Context,
): Promise<MachineConnection> {
	const holder = { kind: "server" } as const;
	// The id the machine's streams open on: its kept terminals are kept apart by it.
	const boxd = await access.boxdIdOf({ machine }, context);
	const connection = new Connection({
		// A later start (after a drop, or an idle close) opens its stream long after this call: under no caller's context.
		transport: async (token, events) =>
			relayed(await access.target({ machine, holder }, BACKGROUND_CONTEXT), token, events),
	});
	const env = new RemoteExecutionEnv({ connection, id: filesOf(machine), cwd: ROOT });
	let platform: MachinePlatform;
	let home: FolderPath;
	let uploads: string;
	try {
		const info = await connection.info(context.abortSignal);
		platform = info.os === "windows" ? "windows" : "posix";
		uploads = remoteUploadsDir(info);
		const placed = await placedFolder(env, info.home, context);
		if (!placed.ok) throw placed.error;
		home = placed.value;
	} catch (error) {
		void connection.close();
		throw error;
	}
	const http = connectionFetch(connection);
	return {
		host: {
			env,
			hidden: [],
			platform,
			home,
			uploads,
			terminals: ownTerminals(keptTerminals(connection), boxd),
			fetch: http.fetch,
		},
		close: () => {
			http.close();
			void connection.close();
		},
	};
}

/** Pi's scope `scope` on boxd machine `boxd` alone: see the file's head. */
function machineScope(scope: string, boxd: string): string {
	return `${scope}@boxd:${boxd}`;
}

/**
 * `terminals` with every scope kept to boxd machine `boxd` (`machineScope`): see the file's head. An attach or close by
 * id that finds no such terminal tries Pi's scope as given too: a terminal opened by an early build, before
 * scopes named the machine. Only Pi's rows of this machine name such an id, so it is this machine's own; the list,
 * which a copy's Settings read, never shows that scope.
 */
export function ownTerminals(terminals: KeptTerminals, boxd: string): KeptTerminals {
	const own = (scope: string) => machineScope(scope, boxd);
	return {
		open: (options) =>
			terminals.open(
				options.keep === undefined
					? options
					: { ...options, keep: { ...options.keep, scope: own(options.keep.scope) } },
			),
		attach: (options) =>
			orEarlier(
				() => terminals.attach({ ...options, scope: own(options.scope) }),
				() => terminals.attach(options),
			),
		list: (scope) => terminals.list(own(scope)),
		close: (scope, id) =>
			orEarlier(
				() => terminals.close(own(scope), id),
				() => terminals.close(scope, id),
			),
	};
}

/** `now`'s result; when it finds no such terminal (`ENOENT`), `earlier`'s. */
async function orEarlier<T>(now: () => Promise<T>, earlier: () => Promise<T>): Promise<T> {
	try {
		return await now();
	} catch (error) {
		if ((error as { code?: unknown } | null)?.code !== "ENOENT") throw error;
		return earlier();
	}
}
