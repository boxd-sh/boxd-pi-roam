// `BoxdAccess`: the plugin's one writer and the one place that talks to boxd, on the server.
//
// - Keys: a person stages a key in their draft (a one-time handle, theirs alone, dropped after 15 minutes); a make or
//   `setKey` puts it in Pi's vault (`Secrets`) and keeps only the vault's token. The key is read from the vault into one
//   boxd client per connection, in this object's memory, and never leaves the server.
// - Machines: an attach checks the machine at boxd; a create runs after the make committed (`made`, which Pi retries)
//   and finds a machine an earlier try made by its label first, so a retry never makes a second one. A delete at boxd
//   happens only through `deleteOnBoxd`, for a machine this thing created, by its id, after its name was typed and its
//   label checked again at boxd. Removing a thing from Pi never deletes the machine at boxd.
// - Channels: every pi-env stream to a machine opens here, the server's own and each worker's (through the relay, so
//   workers never get the key): the machine is woken or started first, the daemon checked (and put there) and started.
//   An agent's Work is followed: its loss closes the agent's channels.

import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
	arr,
	bool,
	type Caller,
	type Context,
	type Ctx,
	type FacetHost,
	forbidden,
	int,
	invalid,
	lit,
	type MessageData,
	method,
	obj,
	opt,
	PersonId,
	type PiRoamPrincipal,
	type Problem,
	type Reference,
	SessionId,
	sleep,
	str,
	union,
	until,
	untilAborted,
	WorkspaceId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { givesTo, piEnvDaemons, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { machineAvailable, reconnectMachine } from "@earendil-works/pi-roam/v1/server/environments";
import { Secrets, valueUnavailable, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import { type BoxdApi, type BoxdMachineInfo, type BoxdPlace, BoxdProblem, problemOf, sdkApi } from "./boxd-api.ts";
import {
	AccountInput,
	AGENT_LIMITS_DEFAULT,
	AgentLimits,
	AgentMachine,
	BoxdAccount,
	BoxdAccountId,
	BoxdId,
	BoxdMachine,
	BoxdMachineId,
	BoxdTarget,
	type CreateSettings,
	DraftAccount,
	KeyHandle,
	ListedMachine,
	ListedSnapshot,
	ListeningPort,
	MachineInput,
	type MachineSize,
	MadeBy,
	OrgName,
	PreviewBy,
	PreviewCheck,
	PreviewView,
	RegionName,
	SnapshotName,
	type TestResult,
	TestResult as TestResultSchema,
} from "./contract.ts";
import { type DaemonFile, daemonFile, machineArch } from "./daemon.ts";
import { GATE_PORT, stopGate } from "./gate.ts";
import { messages } from "./messages.ts";
import { machinesPlugin } from "./plugin.ts";
import {
	checkPreview,
	closePreview,
	type Fetcher,
	keyOf,
	linkOf,
	listeningPorts,
	openPreview,
	type Preview,
	type PreviewParts,
	previewView,
	setPreviewPublic,
} from "./preview.ts";
import { type OpenChannel, Relay, type Ticketed } from "./relay.ts";
import { BoxdStore, type StoredAccount, type StoredMachine } from "./store.ts";
import { openStream } from "./transport.ts";

/** Who holds a machine's target: the server itself (its connector), or a session's agent working in a workspace. */
const Holder = union([
	obj({ kind: lit("server") }),
	obj({ kind: lit("agent"), workspace: WorkspaceId, session: SessionId }),
]);

/** The draft a key is staged for. */
const DraftOf = obj({ workspace: WorkspaceId, account: DraftAccount });

/** The plugin's writer: see the file's head. */
export const BoxdAccess = machinesPlugin.local("access", {
	// 2: boxdIdOf. 3: the previews. 4: private previews. 5: copies, agents' makes, snapshots.
	version: 5,
	params: {},
	members: {
		stageKey: method(obj({ person: PersonId, draft: DraftOf, key: str() }), KeyHandle),
		makeAccount: method(obj({ thing: BoxdAccountId, input: AccountInput, person: PersonId })),
		setKey: method(obj({ thing: BoxdAccountId, key: KeyHandle, person: PersonId })),
		setPlace: method(obj({ thing: BoxdAccountId, org: OrgName, region: RegionName })),
		test: method(
			obj({
				account: opt(BoxdAccountId),
				key: opt(KeyHandle),
				person: opt(PersonId),
				org: OrgName,
				region: RegionName,
			}),
			TestResultSchema,
		),
		machines: method(obj({ account: BoxdAccountId }), arr(ListedMachine)),
		attach: method(obj({ thing: BoxdMachineId, account: BoxdAccountId, machine: BoxdId })),
		/**
		 * Plans a machine thing's make (`making`) by `madeBy` in `place`: a create, a fork or a machine from a snapshot.
		 * Agents' makes are held to the connection's limits, counted and reserved here one at a time per connection.
		 */
		plan: method(obj({ thing: BoxdMachineId, place: WorkspaceId, input: MachineInput, madeBy: MadeBy })),
		setAgents: method(obj({ thing: BoxdAccountId, limits: AgentLimits })),
		agentMachines: method(obj({ thing: BoxdAccountId }), arr(AgentMachine)),
		snapshots: method(obj({ account: BoxdAccountId }), arr(ListedSnapshot)),
		saveSnapshot: method(obj({ thing: BoxdMachineId, name: SnapshotName, agents: bool() })),
		/** Waits until the snapshot machine thing `thing` is saving is ready; its status then. */
		snapshotDone: method(obj({ thing: BoxdMachineId }), str()),
		deleteSnapshot: method(obj({ account: BoxdAccountId, name: SnapshotName })),
		create: method(obj({ thing: BoxdMachineId })),
		retryCreate: method(obj({ thing: BoxdMachineId })),
		refresh: method(obj({ thing: BoxdMachineId })),
		hibernate: method(obj({ thing: BoxdMachineId })),
		deleteOnBoxd: method(obj({ thing: BoxdMachineId, name: str() })),
		forgetAccount: method(obj({ thing: BoxdAccountId })),
		forgetMachine: method(obj({ thing: BoxdMachineId })),
		target: method(obj({ machine: BoxdMachineId, holder: Holder }), BoxdTarget),
		boxdIdOf: method(obj({ machine: BoxdMachineId }), str()),
		previewOpen: method(
			obj({
				thing: BoxdMachineId,
				port: int({ min: 1, max: 65535 }),
				public: opt(bool()),
				by: PreviewBy,
				attached: bool(),
				replace: bool(),
				name: opt(str({ max: 40 })),
			}),
			PreviewView,
		),
		previewClose: method(obj({ thing: BoxdMachineId })),
		previewCheck: method(obj({ thing: BoxdMachineId }), PreviewCheck),
		previewWake: method(obj({ thing: BoxdMachineId })),
		/** The ports something listens on, on the machine now (it wakes it, as any command). */
		previewPorts: method(obj({ thing: BoxdMachineId }), arr(ListeningPort)),
		/** The machine's status at boxd now (`running`, `hibernated`, ...), read without waking it. */
		previewStatus: method(obj({ thing: BoxdMachineId }), str()),
		/** A private preview's link, with a new key when `fresh` (`preview.ts`, `linkOf`). */
		previewLink: method(obj({ thing: BoxdMachineId, fresh: bool() }), str()),
		/** Makes the preview public or private: a person's choice. */
		previewSetPublic: method(obj({ thing: BoxdMachineId, public: bool() }), PreviewView),
	},
});

/** Whether session `session`'s agents may work on `machine` in `workspace` now, live. */
const BoxdHolder = machinesPlugin.local("holder", {
	version: 1,
	params: { workspace: WorkspaceId, machine: BoxdMachineId, session: SessionId },
	members: { works: bool() },
});

/** A relay ticket's holder, and an agent's live Work. */
type Ticket = Ticketed & { readonly work: Reference<typeof BoxdHolder> | undefined };

/** How many staged keys one person may have waiting. */
const MAX_STAGED = 5;

/** How long a staged key waits for its make, change or test. */
const STAGED_MS = 15 * 60_000;

/** How long a machine may take to run again after a wake or start. */
const READY_MS = 120_000;

/** The labels every machine the plugin creates carries; `THING_LABEL` names the thing it was made for. */
export const MANAGED_LABEL = "managed-by";
export const THING_LABEL = "pi-roam-thing";
/** The connection a machine agents made counts against (`none` on every other machine the plugin makes). */
export const AGENT_LABEL = "pi-roam-agent";

/** How long a snapshot may take to be ready before Pi stops following it. */
const SNAPSHOT_MS = 15 * 60_000;

/** The hibernate time of an agents' machine whose source never hibernates: agents' machines always do. */
const AGENT_HIBERNATE_S = 30 * 60;

/** The ports boxd's main address finds by itself, in its order, when it is not pinned to one. */
const AUTO_PORTS: ReadonlySet<number> = new Set([80, 443, 8080, 8000, 3000, 5000, 5173]);

/** Ports every boxd machine listens on by itself: not what a copy carried along. */
const BOXD_PORTS: ReadonlySet<number> = new Set([14500]);

/** vCPUs of each size, to hold agents to the connection's limit. */
const VCPUS: Readonly<Record<MachineSize, number>> = { "1x4": 1, "2x8": 2, "4x16": 4, "8x32": 8 };

/** vCPUs and memory of each size. */
const SIZES: Readonly<Record<MachineSize, { vcpu: number; memory: string }>> = {
	"1x4": { vcpu: 1, memory: "4G" },
	"2x8": { vcpu: 2, memory: "8G" },
	"4x16": { vcpu: 4, memory: "16G" },
	"8x32": { vcpu: 8, memory: "32G" },
};

/** What the server facet hands `BoxdAccess`: how a connection's API is made (the SDK's, or a test's fake). */
export type AccessOptions = {
	readonly apiOf: (key: string, place: BoxdPlace) => BoxdApi;
	/** The daemon file for a Linux architecture; Pi Roam's own pi-env daemons by default. */
	readonly daemonPath?: (arch: "x64" | "arm64") => string | undefined;
	/** The name a created machine gets: `prefix` and a hash of the thing's id. */
	readonly namePrefix?: string;
	/** Labels added to every created machine (an operator's own, to find them). */
	readonly extraLabels?: Readonly<Record<string, string>>;
	/** Closes an idle stream after this long at most (it is shorter for machines that hibernate sooner). */
	readonly idleMs?: number;
	/** The server's log for what no person reads. */
	readonly log?: (text: string) => void;
	/** How long a session's agents may be without Work on a machine before their ticket is released (10 min). */
	readonly releaseMs?: number;
	/** What answers a preview's address when it is checked; `fetch` by default. */
	readonly fetch?: Fetcher;
};

/** The SDK's API, Pi Roam's daemons, and the operator's prefix and labels from the server's environment. */
export function defaultOptions(): AccessOptions {
	return {
		apiOf: (key, place) => sdkApi(key, place, process.env.BOXD_PI_ROAM_BASE_URL || undefined),
		namePrefix: process.env.BOXD_PI_ROAM_MACHINE_PREFIX || "pi-roam-",
		extraLabels: labelsOf(process.env.BOXD_PI_ROAM_LABELS ?? ""),
		log: (text) => console.warn(text),
	};
}

/** `k=v,k=v` as labels; entries without `=` are left out. */
export function labelsOf(text: string): Record<string, string> {
	const labels: Record<string, string> = {};
	for (const entry of text.split(",")) {
		const at = entry.indexOf("=");
		if (at > 0) labels[entry.slice(0, at).trim()] = entry.slice(at + 1).trim();
	}
	return labels;
}

/** The name a created machine gets: the prefix and the first 10 hex digits of its thing id's SHA-256. */
export function machineNameFor(prefix: string, thing: string): string {
	return `${prefix}${createHash("sha256").update(thing).digest("hex").slice(0, 10)}`;
}

/**
 * Follows an agent ticket's Work: each time it goes, the ticket's channels close; when it stays gone for `graceMs` (its
 * session ended, or its agents lost Work on the machine for good), the ticket is released and the follow ends. A worker
 * that gets Work back later asks for a new ticket at its next connect. `waitFor(works, context)` resolves once Work is
 * `works`; the context's abort (the ticket revoked, or the object ended) ends the follow.
 */
export async function followWork(
	waitFor: (works: boolean, context: Context) => Promise<unknown>,
	ticket: { close(): void; release(): void },
	graceMs: number,
	context: Context,
): Promise<void> {
	try {
		for (;;) {
			await waitFor(false, context);
			ticket.close();
			const back = waitFor(true, context).then(() => "back" as const);
			back.catch(() => {});
			const outcome = await Promise.race([back, sleep(graceMs, context).then(() => "gone" as const)]);
			if (outcome === "gone") {
				ticket.release();
				return;
			}
		}
	} catch {
		// The ticket was revoked, or the object ended.
	}
}

/** The idle time after which a stream to a machine that hibernates after `hibernateAfter` seconds is closed. */
export function idleMsFor(hibernateAfter: number | undefined, most: number): number {
	// A machine that never hibernates keeps its connection: nothing to let sleep.
	if (hibernateAfter === undefined || hibernateAfter <= 0) return 0;
	return Math.max(15_000, Math.min(most, (hibernateAfter * 1000) / 2));
}

/** A failure as the problem a person reads. */
export function problemFor(error: unknown): Problem {
	const problem = problemOf(error);
	return { message: messages.message(problem.code), details: problem.details };
}

/** A refusal in plain words, for a method's caller. */
function refuse(key: Parameters<typeof messages.message>[0], text: string): Error {
	return invalid("args", `boxd: ${text}`, { message: messages.message(key) as MessageData });
}

/** Serves `BoxdAccess` and `BoxdHolder` on `host`. */
export function serveAccess(host: FacetHost<PiRoamPrincipal>, options: AccessOptions): void {
	host.serve(BoxdHolder, ({ workspace, machine, session }, self) => {
		const caller = { kind: "agent", session } as const;
		const answers = givesTo(self, workspace, caller);
		return { works: self.derive([answers], ([now]) => works(now, machine, caller)) };
	});
	host.serve(BoxdAccess, (_params, self) => {
		const store = self.get(BoxdStore, {});
		const secrets = self.get(Secrets, {});
		const runtime = self.registry(ServerRuntime);
		const live = Promise.withResolvers<Ctx<PiRoamPrincipal>>();
		const log = options.log ?? (() => {});
		const staging = new Staging();
		// One client per connection, made with its key at its revision.
		const clients = new Map<string, { readonly revision: number; readonly api: BoxdApi }>();
		// The machines each connection opened channels for, so a change of the connection reconnects them.
		const machinesOf = new Map<string, Set<string>>();
		// Each machine's architecture, once read.
		const arches = new Map<string, "x64" | "arm64">();
		// Daemon files by path, read once.
		const daemons = new Map<string, Promise<DaemonFile>>();
		const tickets = new Map<string, Ticket>();
		// Machine things removed while their create ran, and machines created but not yet ready, by thing: a removal
		// then deletes the new machine, which nothing in Pi could reach any more.
		const abandoned = new Set<string>();
		const justMade = new Map<string, { readonly api: BoxdApi; readonly made: BoxdMachineInfo }>();
		const deleteOrphan = (api: BoxdApi, made: BoxdMachineInfo) => {
			log(`boxd: ${made.name} (${made.id}) was created for a thing removed meanwhile; deleting it`);
			api.delete(made.id).catch((error: unknown) =>
				log(`boxd: deleting ${made.name} (${made.id}) failed: ${String(error)}`),
			);
		};
		const stops = new Map<string, AbortController>();
		const daemonPath =
			options.daemonPath ?? ((arch: "x64" | "arm64") => piEnvDaemons().for({ platform: "linux", arch }));

		const accountOf = async (thing: string, ctx: Context): Promise<StoredAccount> => {
			const found = await store.accounts.get(thing as BoxdAccountId, ctx);
			if (found === undefined || found.token === "") throw refuse("keyMissing", `no connection ${thing}`);
			return found;
		};
		const machineOf = async (thing: string, ctx: Context): Promise<StoredMachine> => {
			const found = await store.machines.get(thing as BoxdMachineId, ctx);
			if (found === undefined) throw new Error(`boxd: no machine ${thing}`);
			return found;
		};
		const setMachine = (thing: string, change: Partial<StoredMachine>, ctx: Context) =>
			store.machines
				.get(thing as BoxdMachineId, ctx)
				.then((now) =>
					now === undefined
						? undefined
						: store.setMachine({ thing: thing as BoxdMachineId, machine: { ...now, ...change } }, ctx),
				);
		const setAccountProblem = async (thing: string, problem: Problem | null, ctx: Context) => {
			const now = await store.accounts.get(thing as BoxdAccountId, ctx);
			if (now === undefined || sameProblem(now.problem, problem)) return;
			await store.patchAccount({ thing: thing as BoxdAccountId, patch: { problem } }, ctx);
		};
		/** The connection's client, made again after its key or place changed. */
		const apiOf = async (account: string, ctx: Context): Promise<BoxdApi> => {
			const stored = await accountOf(account, ctx);
			const kept = clients.get(account);
			if (kept !== undefined && kept.revision === stored.revision) return kept.api;
			let api: BoxdApi;
			try {
				api = await withSecret(
					secrets,
					{ thing: account as BoxdAccountId, token: stored.token },
					(bytes) => options.apiOf(new TextDecoder().decode(bytes), { org: stored.org, region: stored.region }),
					ctx,
				);
			} catch (error) {
				if (valueUnavailable(error)) throw refuse("keyMissing", "the key is not in the vault");
				throw error;
			}
			// Another call made one meanwhile at the same revision: keep the first.
			const raced = clients.get(account);
			if (raced !== undefined && raced.revision === stored.revision) {
				void api.close();
				return raced.api;
			}
			if (raced !== undefined) void raced.api.close();
			clients.set(account, { revision: stored.revision, api });
			return api;
		};
		/** Drops a connection's client and its machines' channels: they reconnect with what is stored now. */
		const restartAccount = async (account: string, ctx: Ctx<PiRoamPrincipal>) => {
			const kept = clients.get(account);
			clients.delete(account);
			if (kept !== undefined) void kept.api.close();
			for (const machine of machinesOf.get(account) ?? []) {
				relay.value.closeMachine(machine);
				await reconnectMachine(machine as BoxdMachineId, ctx);
			}
		};
		const daemonFor = async (api: BoxdApi, id: string): Promise<DaemonFile> => {
			let arch = arches.get(id);
			if (arch === undefined) {
				arch = await machineArch(api, id);
				arches.set(id, arch);
			}
			const path = daemonPath(arch);
			if (path === undefined) throw new BoxdProblem("daemon", `no pi-env daemon for linux-${arch} in this Pi`);
			let file = daemons.get(path);
			if (file === undefined) {
				file = readFile(path).then((bytes) => daemonFile(new Uint8Array(bytes)));
				daemons.set(path, file);
				file.catch(() => daemons.delete(path));
			}
			return file;
		};
		/** The machine running: woken from standby or hibernation, started when stopped. */
		const awake = async (api: BoxdApi, id: string): Promise<BoxdMachineInfo> => {
			const now = await api.get(id);
			switch (now.status) {
				case "running":
					return now;
				case "suspended":
				case "hibernated":
					await api.wake(id);
					break;
				case "stopped":
					await api.start(id);
					break;
				case "failed":
					throw new BoxdProblem("machineFailed", `the machine's status at boxd is ${now.status}`);
				case "destroyed":
					throw new BoxdProblem("machineGone", "the machine was deleted at boxd");
			}
			return api.waitUntilReady(id, READY_MS);
		};
		/** What a machine thing's preview works with (see `preview.ts`); refused while the machine can't be reached. */
		const previewParts = async (thing: string, ctx: Context): Promise<PreviewParts> => {
			const machine = await machineOf(thing, ctx);
			const id = boxdIdIn(machine);
			const api = await apiOf(machine.account, ctx);
			return {
				api,
				id,
				attached: machine.origin !== "created",
				...previewRecord(thing, ctx),
				wake: () => awake(api, id),
			};
		};
		const previewRecord = (thing: string, ctx: Context) => ({
			read: async () => (await store.previews.get(thing as BoxdMachineId, ctx))?.preview ?? null,
			write: async (preview: Preview | null) => {
				// A preview that isn't private (or none) has no key: forgotten, so no old link ever opens it again.
				if (preview === null || !preview.private) previewKeys.delete(thing);
				await store.setPreview({ thing: thing as BoxdMachineId, preview: { preview } }, ctx);
			},
			keys: {
				get: () => previewKeys.get(thing),
				set: (key: string | undefined) => {
					if (key === undefined) previewKeys.delete(thing);
					else previewKeys.set(thing, key);
				},
			},
		});
		// Each private preview's key, by machine thing: in memory only, so a server restart makes new ones.
		const previewKeys = new Map<string, string>();
		// One preview change at a time per machine thing (open, close, a removal's close, a delete's forgetting): two at
		// once could leave the address on a port with no preview in Pi, or lose a close.
		const previewTurns = new Map<string, Promise<unknown>>();
		const previewTurn = <T>(thing: string, change: () => Promise<T>): Promise<T> => {
			const before = previewTurns.get(thing) ?? Promise.resolve();
			const mine = before.catch(() => undefined).then(change);
			previewTurns.set(thing, mine);
			const done = () => {
				if (previewTurns.get(thing) === mine) previewTurns.delete(thing);
			};
			mine.then(done, done);
			return mine;
		};
		/** Closes a machine thing's preview; one whose machine is gone at boxd (or never made) is only forgotten. */
		const previewClose = async (thing: string, ctx: Context) => {
			const record = previewRecord(thing, ctx);
			if ((await record.read()) === null) return;
			const machine = await machineOf(thing, ctx);
			if (machine.boxd === null || machine.phase === "deleted") return record.write(null);
			await closePreview({ api: await apiOf(machine.account, ctx), id: machine.boxd.id, ...record }, log);
		};
		/** Records a failure on the machine (and on its connection when it is the key's). */
		const report = async (thing: string, account: string, error: unknown, ctx: Context) => {
			const problem = problemFor(error);
			const code = problemOf(error).code;
			// Only the problem: a machine boxd doesn't find now (another org or region set meanwhile) may be found again,
			// and only the plugin's own delete marks it deleted.
			await setMachine(thing, { problem }, ctx);
			if (code === "badKey" || code === "noAccess") await setAccountProblem(account, problem, ctx);
		};
		const open: OpenChannel<Ticket> = async (ticket, token, events, signal) => {
			if (ticket.work !== undefined && !ticket.work.works.value) throw refuse("notAgent", "no Work on the machine");
			const ctx = await live.promise;
			const context = withAbortSignal(signal, ctx);
			const machine = await machineOf(ticket.machine, context);
			const id = boxdIdIn(machine);
			const seen = machinesOf.get(machine.account) ?? new Set<string>();
			machinesOf.set(machine.account, seen);
			seen.add(ticket.machine);
			try {
				const api = await apiOf(machine.account, context);
				const facts = await awake(api, id);
				const transport = await openStream(
					{
						api,
						machine: id,
						daemon: () => daemonFor(api, id),
						idleMs: idleMsFor(facts.hibernateAfter, options.idleMs ?? 5 * 60_000),
						log,
					},
					token,
					events,
					signal,
				);
				const boxd = { id, name: facts.name, region: facts.region, status: facts.status };
				const changed =
					machine.problem !== null ||
					machine.hibernateAfter !== facts.hibernateAfter ||
					JSON.stringify(machine.boxd) !== JSON.stringify(boxd);
				if (changed)
					await setMachine(ticket.machine, { problem: null, boxd, hibernateAfter: facts.hibernateAfter }, ctx);
				return transport;
			} catch (error) {
				// An opening its holder left says nothing about the machine.
				if (!signal.aborted) await report(ticket.machine, machine.account, error, ctx);
				throw error;
			}
		};
		const relay = self.open(
			// Named by the Pi's data directory: two Pis on one machine get two relays.
			() => Relay.start(runtime.value.dataDir ?? `pid-${process.pid}`, open, log),
			(opened) => opened.end(),
		);
		/** Drops ticket `key`: its channels close, its Work follow ends, its hold on the holder goes. */
		const release = (key: string) => {
			const ticket = tickets.get(key);
			tickets.delete(key);
			stops.get(key)?.abort();
			stops.delete(key);
			ticket?.work?.release();
			relay.value.revoke(key);
		};
		const follow = (ticket: Ticket, work: Reference<typeof BoxdHolder>, context: Context) =>
			followWork(
				(want, c) => until(work.works, (now) => now === want, c),
				{ close: () => relay.value.close(ticket.key), release: () => release(ticket.key) },
				options.releaseMs ?? 10 * 60_000,
				context,
			);
		self.onLive(async (ctx) => {
			live.resolve(ctx);
			// Snapshots a restart left saving are followed again until ready or failed.
			void store
				.savingSnapshots({}, ctx)
				.then(async (saving) => {
					for (const thing of saving) {
						const machine = await store.machines.get(thing, ctx);
						if (machine !== undefined) followAgain(thing, machine);
					}
				})
				.catch((error: unknown) => log(`boxd: reading the snapshots being saved failed: ${String(error)}`));
			await untilAborted(ctx);
			for (const { api } of clients.values()) void api.close();
			clients.clear();
			staging.close();
		});
		/** A test of `key` with `place`: the key, the org, the machines. */
		const runTest = async (api: BoxdApi, place: BoxdPlace): Promise<TestResult> => {
			try {
				const listed = await api.list();
				return {
					ok: true,
					steps: [
						{ step: "key", ok: true, message: messages.message("keyOk"), details: "" },
						{
							step: "org",
							ok: true,
							message: place.org === "" ? messages.message("orgOwn") : messages.message("orgOk", place.org),
							details: "",
						},
						{
							step: "machines",
							ok: true,
							message: messages.message("machinesOk", String(listed.length)),
							details: "",
						},
					],
				};
			} catch (error) {
				const problem = problemOf(error);
				const failed = { ok: false, message: messages.message(problem.code), details: problem.details };
				const skipped = { ok: false, message: messages.message("notTested"), details: "" };
				const keyFailed = problem.code !== "noAccess" && problem.code !== "notFound";
				return {
					ok: false,
					steps: keyFailed
						? [
								{ step: "key", ...failed },
								{ step: "org", ...skipped },
								{ step: "machines", ...skipped },
							]
						: [
								{ step: "key", ok: true, message: messages.message("keyOk"), details: "" },
								{ step: "org", ...failed },
								{ step: "machines", ...skipped },
							],
				};
			}
		};
		/**
		 * Creates machine thing `thing` at boxd (a new machine, a fork or one from a snapshot), or adopts the one an
		 * earlier try made (found by its label and name).
		 */
		const createMachine = async (thing: string, ctx: Context): Promise<void> => {
			const machine = await machineOf(thing, ctx);
			if (machine.phase !== "creating") return;
			const settings = machine.settings;
			const copy = machine.copy;
			if (settings === null && copy === null) return;
			const api = await apiOf(machine.account, ctx);
			// Every label set, also over what a fork or a snapshot's machine inherits from its source.
			const labels = {
				...options.extraLabels,
				[MANAGED_LABEL]: "pi-roam",
				[THING_LABEL]: thing,
				[AGENT_LABEL]: machine.madeBy?.kind === "agent" ? machine.account : "none",
			};
			// The name planned at the make: a prefix changed since (a server restarted with another one) changes nothing.
			const name = machine.plannedName ?? machineNameFor(options.namePrefix ?? "pi-roam-", thing);
			// By its name as well as its label: a fork, or a machine made from a snapshot, carries the label too.
			const found = async () =>
				(await api.list({ [THING_LABEL]: thing })).find(
					(m) =>
						m.labels[THING_LABEL] === thing &&
						m.name === name &&
						m.status !== "destroyed" &&
						m.status !== "failed",
				);
			const hours = copy === null ? settings?.deleteAfterHours : copy.deleteAfterHours;
			let made = await found();
			if (made === undefined) {
				try {
					if (copy === null && settings !== null)
						made = await api.create({
							name,
							labels,
							...SIZES[settings.size],
							hibernateAfter: settings.hibernateAfterMinutes * 60,
							...(hours === undefined ? {} : { deleteAfter: hours * 3600 }),
						});
					else if (copy?.kind === "fork")
						// Never the source's timer: the fork gets what was asked (none: 0).
						made = await forkSettled(api, copy.ref, {
							name,
							labels,
							deleteAfter: hours === undefined ? 0 : hours * 3600,
						});
					else if (copy !== null)
						// Explicit, as for a fork: none asked is none (0), never a timer the snapshot carried.
						made = await api.restore({
							snapshot: copy.ref,
							name,
							labels,
							deleteAfter: hours === undefined ? 0 : hours * 3600,
						});
				} catch (error) {
					// The create may have happened even though its answer was lost: look again before calling it failed.
					made = await found().catch(() => undefined);
					if (made === undefined) throw error;
				}
			}
			if (made === undefined) return;
			const facts = { id: made.id, name: made.name, region: made.region, status: made.status };
			// A thing removed while its create ran leaves a machine nobody can reach from Pi: it goes (`forgetMachine`
			// does it when the removal comes after this point).
			if (abandoned.delete(thing)) {
				deleteOrphan(api, made);
				return;
			}
			justMade.set(thing, { api, made });
			// Recorded before anything else can fail, so its name shows and Delete at boxd can reach it.
			await setMachine(thing, { boxd: facts }, ctx);
			if (machine.madeBy?.kind === "agent") await noteAgentMade(machine.account, thing, made, ctx);
			// Set apart from the create, so a machine adopted from an earlier try gets it too.
			const hibernateAfter = copy === null ? (settings?.hibernateAfterMinutes ?? 0) * 60 : copy.hibernateAfter;
			if (made.hibernateAfter !== hibernateAfter) {
				await api.setHibernateAfter(made.id, hibernateAfter);
				made = { ...made, hibernateAfter };
			}
			let listening = copy?.listening ?? null;
			let closed = copy?.closed ?? false;
			if (copy !== null && listening === null) {
				// A copy's address must not show what it reached on the source (a preview). The source's gate came along
				// with its memory and disk: it is stopped and removed here (a private preview is the source's alone).
				const route = await api.route(made.id);
				const gated = (await stopGate(api, made.id)) || (!route.auto && route.port === GATE_PORT);
				listening = await listeningPorts(api, made.id)
					.then((ports) => ports.filter((one) => !BOXD_PORTS.has(one.port) && one.port !== GATE_PORT))
					.catch(() => null);
				// Back to the port boxd finds, unless the source's preview was private and an app here listens where
				// boxd would find it: then the address points at the gate's port, where nothing answers now. Decided
				// by the gate the copy carried, whatever its address came back as (a snapshot's machine may come back
				// with its address finding its port itself).
				const exposed = listening?.some((one) => !one.loopback && AUTO_PORTS.has(one.port)) ?? true;
				closed = gated && exposed;
				if (closed && (route.auto || route.port !== GATE_PORT)) await api.setRoutePort(made.id, GATE_PORT);
				if (!route.auto && !closed) await api.setRoutePort(made.id, "auto");
			}
			await setMachine(
				thing,
				{
					phase: "ready",
					problem: null,
					boxd: { id: made.id, name: made.name, region: made.region, status: made.status },
					hibernateAfter: made.hibernateAfter,
					...(copy === null ? {} : { copy: { ...copy, listening, closed } }),
				},
				ctx,
			);
			// Ready: from here a removal keeps the machine at boxd, as for any machine Pi made.
			justMade.delete(thing);
		};
		/** Notes in the connection's ledger that boxd made machine `made` for the agents' thing `thing`. */
		const noteAgentMade = (account: string, thing: string, made: BoxdMachineInfo, ctx: Context) =>
			agentTurn(account, async () => {
				const now = await accountOf(account, ctx);
				const agentMade = now.agentMade.map((entry) =>
					entry.thing === thing ? { ...entry, boxd: made.id, name: made.name } : entry,
				);
				await store.setAgentMade({ thing: account as BoxdAccountId, agentMade }, ctx);
			});
		// One agents' make at a time per connection: the count and the reservation are one step, so calls at the same
		// time can't pass the maximum together. The ledger is stored, so a restart keeps the count.
		const agentTurns = new Map<string, Promise<unknown>>();
		const agentTurn = <T>(account: string, change: () => Promise<T>): Promise<T> => {
			const before = agentTurns.get(account) ?? Promise.resolve();
			const mine = before.catch(() => undefined).then(change);
			agentTurns.set(account, mine);
			const done = () => {
				if (agentTurns.get(account) === mine) agentTurns.delete(account);
			};
			mine.then(done, done);
			return mine;
		};
		/**
		 * The connection's ledger of agents' machines that still count: reserved and not made yet (for a while), or
		 * made and still at boxd. Machines at boxd labelled for the connection that the ledger lost count too.
		 */
		const agentsCounted = async (account: string, ctx: Context) => {
			const api = await apiOf(account, ctx);
			const atBoxd = (await api.list({ [AGENT_LABEL]: account })).filter(
				(m) => m.labels[AGENT_LABEL] === account && m.status !== "destroyed",
			);
			// Read after boxd answered: a switch-off or a new limit set meanwhile decides.
			const stored = await accountOf(account, ctx);
			const ids = new Set(atBoxd.map((m) => m.id));
			const kept: typeof stored.agentMade = [];
			for (const entry of stored.agentMade) {
				if (entry.boxd !== "") {
					if (ids.has(entry.boxd)) kept.push(entry);
					continue;
				}
				// Not made yet: held while its thing is being made, or its create failed and may be tried again. A thing
				// removed meanwhile has its new machine deleted, so it holds nothing.
				const phase = (await store.machines.get(entry.thing as BoxdMachineId, ctx))?.phase;
				if (phase === "creating" || phase === "failed") kept.push(entry);
			}
			const known = new Set(kept.map((entry) => entry.boxd));
			const lost = atBoxd
				.filter((m) => !known.has(m.id))
				.map((m) => ({ thing: m.labels[THING_LABEL] ?? "", boxd: m.id, name: m.name, session: "", at: 0 }));
			return { stored, kept, counted: [...kept, ...lost] };
		};
		/** Plans a machine thing's make: see `plan`. */
		const planMachine = async (
			thing: string,
			place: string,
			input: MachineInput,
			madeBy: MadeBy,
			ctx: Context,
		): Promise<void> => {
			if (input.kind === "attach") throw refuse("agentsNoAttach", "attach through plan");
			// The key must be in the vault before the thing is made: a create can't start without it.
			const api = await apiOf(input.account, ctx);
			const agents = madeBy.kind === "agent";
			let settings: CreateSettings | null = null;
			let copy: StoredMachine["copy"] = null;
			// A fork's vCPUs are its source's.
			let sourceVcpu = 0;
			if (input.kind === "create") settings = input.settings;
			else if (input.kind === "fork") {
				const source = await store.machines.get(input.source as BoxdMachineId, ctx);
				if (source === undefined || source.account !== input.account)
					throw refuse("forkSource", `no machine ${input.source} of this connection`);
				if (!agents && source.origin !== "created" && input.attached !== true)
					throw refuse("forkAsk", "a fork of an attached machine needs the person's yes");
				if (agents && source.origin !== "created")
					throw refuse(
						"agentsAttached",
						"agents may not fork a machine Pi didn't create: ask a person to fork it",
					);
				const id = boxdIdIn(source);
				// Read, never woken: a fork of a sleeping machine leaves it asleep.
				const facts = await api.get(id);
				sourceVcpu = facts.vcpu;
				copy = {
					kind: "fork",
					ref: id,
					name: facts.name,
					hibernateAfter: facts.hibernateAfter,
					...(input.deleteAfterHours === undefined ? {} : { deleteAfterHours: input.deleteAfterHours }),
					listening: null,
					closed: false,
				};
			} else {
				const snapshot = await api.snapshot(input.snapshot);
				copy = {
					kind: "snapshot",
					ref: snapshot.name,
					name: snapshot.name,
					hibernateAfter: input.hibernateAfterMinutes * 60,
					...(input.deleteAfterHours === undefined ? {} : { deleteAfterHours: input.deleteAfterHours }),
					listening: null,
					closed: false,
				};
			}
			const record = async (): Promise<void> => {
				await store.setMachine(
					{
						thing: thing as BoxdMachineId,
						machine: {
							account: input.account,
							origin: "created",
							boxd: null,
							settings,
							phase: "creating",
							problem: null,
							plannedName: machineNameFor(options.namePrefix ?? "pi-roam-", thing),
							place,
							madeBy,
							copy,
							snapshot: null,
						},
					},
					ctx,
				);
			};
			if (madeBy.kind !== "agent") return record();
			// Agents: their limits, always isolated (every machine Pi makes is), always hibernating.
			await agentTurn(input.account, async () => {
				const { stored, kept, counted } = await agentsCounted(input.account, ctx);
				const limits = stored.agents;
				if (!limits.on)
					throw refuse(
						"agentsOff",
						"agents may not create machines with this connection: ask a person to switch on Agents can create machines in its Settings",
					);
				if (counted.length >= limits.max)
					throw refuse(
						"agentsFull",
						`agents made ${counted.length} machines with this connection that still exist; the maximum is ${limits.max}. Work on one of them (boxd__machines__machine__list names them), or ask a person to delete one or raise the maximum in the connection's Settings`,
					);
				if (settings !== null) {
					if (VCPUS[settings.size] > VCPUS[limits.size])
						throw refuse(
							"agentsTooBig",
							`the largest size agents may create is ${limits.size}: ask for that or smaller`,
						);
					settings = {
						size: settings.size,
						hibernateAfterMinutes: settings.hibernateAfterMinutes > 0 ? settings.hibernateAfterMinutes : 30,
						...(limits.deleteAfterHours === null ? {} : { deleteAfterHours: limits.deleteAfterHours }),
					};
				}
				if (copy !== null && sourceVcpu > VCPUS[limits.size])
					throw refuse(
						"agentsTooBig",
						`this machine has ${sourceVcpu} vCPUs, more than agents may make with this connection (${limits.size}): ask a person to fork it`,
					);
				if (copy !== null)
					copy = {
						...copy,
						hibernateAfter: copy.hibernateAfter > 0 ? copy.hibernateAfter : AGENT_HIBERNATE_S,
						...(limits.deleteAfterHours === null ? {} : { deleteAfterHours: limits.deleteAfterHours }),
					};
				await store.setAgentMade(
					{
						thing: input.account,
						agentMade: [...kept, { thing, boxd: "", name: "", session: madeBy.session, at: Date.now() }],
					},
					ctx,
				);
				await record();
			});
		};
		/** Follows snapshot `name` of machine thing `thing` until it is ready, failed or too late. */
		const followSnapshot = async (thing: string, account: string, name: string, started: number) => {
			const own = await live.promise;
			const set = (status: "ready" | "failed", problem: Problem | null) =>
				setMachine(thing, { snapshot: { name, status, at: started, problem } }, own);
			for (;;) {
				await sleep(2_000, own);
				try {
					const now = await (await apiOf(account, own)).snapshot(name);
					if (now.status === "ready") return set("ready", null);
					if (now.status === "failed" || now.status === "error")
						return set(
							"failed",
							problemFor(new BoxdProblem("refused", `the snapshot's status is ${now.status}`)),
						);
				} catch (error) {
					if (!passing(error)) return set("failed", problemFor(error));
				}
				if (Date.now() - started > SNAPSHOT_MS)
					return set(
						"failed",
						problemFor(new BoxdProblem("timedOut", "the snapshot was not ready in 15 minutes")),
					);
			}
		};
		const snapshotFollows = new Map<string, Promise<unknown>>();
		/** Follows a snapshot being saved, once per machine thing at a time. */
		const followSave = (thing: string, account: string, name: string, started: number) => {
			if (snapshotFollows.has(thing)) return;
			const following = followSnapshot(thing, account, name, started)
				.catch((error: unknown) => log(`boxd: following snapshot ${name} failed: ${String(error)}`))
				.finally(() => snapshotFollows.delete(thing));
			snapshotFollows.set(thing, following);
		};
		/** Follows again a snapshot a restart left saving. */
		const followAgain = (thing: string, machine: StoredMachine) => {
			if (machine.snapshot?.status === "saving")
				followSave(thing, machine.account, machine.snapshot.name, machine.snapshot.at);
		};
		/**
		 * `createMachine`, its failure recorded. After the make (`made`, which Pi retries) a passing failure is thrown to
		 * be retried and a lasting one ends in `failed`; a person's Try again (`retried`), which nothing retries, ends in
		 * `failed` either way, so Try again is offered again.
		 */
		const createRecorded = async (thing: string, ctx: Context, retried = false): Promise<void> => {
			try {
				await createMachine(thing, ctx);
			} catch (error) {
				// Ended here, not cut by the thing's removal (which aborts `ctx`): a failed thing keeps its machine.
				if (!ctx.abortSignal?.aborted) justMade.delete(thing);
				const code = problemOf(error).code;
				// Not `rateLimited`: boxd answers a quota with it, and a create retried until quota frees up would come
				// days later, unasked. Try again is there for a person.
				const passing = !retried && (code === "unreachable" || code === "timedOut");
				await setMachine(thing, { problem: problemFor(error), ...(passing ? {} : { phase: "failed" }) }, ctx);
				if (passing || retried) throw error;
			}
		};
		return {
			stageKey: async ({ person, draft, key }) => {
				// A blank key would let the SDK fall back to the server's own boxd credentials.
				const trimmed = key.trim();
				if (trimmed.length < 8 || /\s/.test(trimmed)) throw refuse("badKey", "that is no API key");
				return staging.put(person, `${draft.workspace} ${draft.account}`, trimmed);
			},
			makeAccount: async ({ thing, input, person }, ctx) => {
				const key = staging.take(person, input.key);
				try {
					const token = await secrets.put({ thing, value: key }, ctx);
					await store.setAccount(
						{
							thing,
							account: {
								org: input.org,
								region: input.region,
								token,
								keySavedAt: Date.now(),
								revision: 1,
								problem: null,
								agents: { ...AGENT_LIMITS_DEFAULT },
								agentMade: [],
								snapshotsMade: [],
							},
						},
						ctx,
					);
				} finally {
					key.fill(0);
				}
				return null;
			},
			setKey: async ({ thing, key: handle, person }, ctx) => {
				const now = await accountOf(thing, ctx).catch(() => undefined);
				const key = staging.take(person, handle);
				try {
					let token: string;
					if (now !== undefined && now.token !== "") {
						await secrets.replace({ thing, token: now.token, value: key }, ctx);
						token = now.token;
					} else token = await secrets.put({ thing, value: key }, ctx);
					// Only the key's fields: what changed meanwhile (the agents' ledger, snapshots) stays.
					const fresh = await store.accounts.get(thing, ctx);
					if (fresh === undefined)
						await store.setAccount(
							{
								thing,
								account: {
									org: "",
									region: "",
									token,
									keySavedAt: Date.now(),
									revision: 1,
									problem: null,
									agents: { ...AGENT_LIMITS_DEFAULT },
									agentMade: [],
									snapshotsMade: [],
								},
							},
							ctx,
						);
					else
						await store.patchAccount(
							{
								thing,
								patch: { token, keySavedAt: Date.now(), revision: fresh.revision + 1, problem: null },
							},
							ctx,
						);
				} finally {
					key.fill(0);
				}
				await restartAccount(thing, ctx);
				return null;
			},
			setPlace: async ({ thing, org, region }, ctx) => {
				const now = await accountOf(thing, ctx);
				await store.patchAccount({ thing, patch: { org, region, revision: now.revision + 1, problem: null } }, ctx);
				await restartAccount(thing, ctx);
				return null;
			},
			test: async ({ account, key, person, org, region }, ctx) => {
				if (key !== undefined) {
					if (person === undefined) throw refuse("staleKey", "a staged key needs its person");
					const staged = staging.peek(person, key);
					const api = options.apiOf(new TextDecoder().decode(staged), { org, region });
					staged.fill(0);
					try {
						return await runTest(api, { org, region });
					} finally {
						void api.close();
					}
				}
				if (account === undefined) throw refuse("staleKey", "nothing to test");
				const stored = await accountOf(account, ctx);
				const result = await withSecret(
					secrets,
					{ thing: account, token: stored.token },
					async (bytes) => {
						const api = options.apiOf(new TextDecoder().decode(bytes), { org, region });
						try {
							return await runTest(api, { org, region });
						} finally {
							void api.close();
						}
					},
					ctx,
				);
				// A test of the saved settings tells the connection's problem.
				if (org === stored.org && region === stored.region) {
					const failed = result.steps.find((step) => !step.ok);
					await setAccountProblem(
						account,
						failed === undefined ? null : { message: failed.message, details: failed.details },
						ctx,
					);
				}
				return result;
			},
			machines: async ({ account }, ctx) => {
				const api = await apiOf(account, ctx);
				const listed = await api.list();
				return listed
					.filter((m) => m.status !== "destroyed")
					.map((m) => ({ id: m.id, name: m.name, status: m.status, region: m.region, isolated: m.isolated }))
					.sort((a, b) => a.name.localeCompare(b.name));
			},
			attach: async ({ thing, account, machine }, ctx) => {
				const api = await apiOf(account, ctx);
				const facts = await api.get(machine);
				// One thing per machine: two would close each other's connections and share its idle and its delete.
				const holder = await store.holderOf({ boxd: facts.id, except: thing }, ctx);
				if (holder !== null)
					throw refuse("alreadyInPi", `machine ${facts.id} is already a machine in Pi (${holder})`);
				await store.setMachine(
					{
						thing,
						machine: {
							account,
							origin: "attached",
							boxd: { id: facts.id, name: facts.name, region: facts.region, status: facts.status },
							settings: null,
							phase: "ready",
							problem: null,
							hibernateAfter: facts.hibernateAfter,
							place: "",
							madeBy: null,
							copy: null,
							snapshot: null,
						},
					},
					ctx,
				);
				return null;
			},
			plan: async ({ thing, place, input, madeBy }, ctx) => {
				if (madeBy.kind === "agent" && input.kind === "snapshot")
					throw refuse("agentsNoSnapshotMake", "agents make machines new or as forks");
				await planMachine(thing, place, input, madeBy, ctx);
				return null;
			},
			setAgents: async ({ thing, limits }, ctx) => {
				await accountOf(thing, ctx);
				await store.patchAccount({ thing, patch: { agents: limits } }, ctx);
				return null;
			},
			agentMachines: async ({ thing }, ctx) => {
				const { counted } = await agentsCounted(thing, ctx);
				return counted.map(({ thing, name, session, at }) => ({ thing, name, session, at }));
			},
			snapshots: async ({ account }, ctx) => {
				const stored = await accountOf(account, ctx);
				const listed = await (await apiOf(account, ctx)).snapshots();
				return listed
					.map((one) => ({
						name: one.name,
						status: one.status,
						sizeBytes: one.sizeBytes,
						createdAt: one.createdAt,
						storage: one.storage,
						mine: stored.snapshotsMade.some(
							(made) =>
								made.name === one.name &&
								(made.id === one.id || (made.id === "" && one.createdAt >= made.at - 60_000)),
						),
					}))
					.sort((a, b) => b.createdAt - a.createdAt);
			},
			saveSnapshot: async ({ thing, name, agents }, ctx) => {
				const machine = await machineOf(thing, ctx);
				const id = boxdIdIn(machine);
				if (agents) {
					const stored = await accountOf(machine.account, ctx);
					if (!stored.agents.on)
						throw refuse(
							"agentsOff",
							"agents may not save snapshots with this connection: ask a person to switch on Agents can create machines in its Settings",
						);
					if (machine.origin !== "created")
						throw refuse(
							"agentsAttached",
							"agents may not save a snapshot of a machine Pi didn't create: ask a person to save it",
						);
				}
				// One at a time per machine; one left saving by a restart is followed again, and one older than its limit
				// no longer holds the machine.
				const busy = (now: StoredMachine) => {
					if (now.snapshot?.status === "saving" && Date.now() - now.snapshot.at < SNAPSHOT_MS) {
						followAgain(thing, now);
						throw refuse("snapshotBusy", "a snapshot is being saved");
					}
				};
				busy(machine);
				const api = await apiOf(machine.account, ctx);
				// A snapshot needs a running machine.
				await awake(api, id);
				const account = machine.account as BoxdAccountId;
				// One save at a time per connection: the name's check, the entry and the save are one step, so two saves
				// of one name can't both pass (a save over a name makes a new version of that snapshot).
				const started = await agentTurn(`snapshots ${account}`, async () => {
					// Read again in the turn: another save of this machine may have started meanwhile.
					busy(await machineOf(thing, ctx));
					const listed = await api.snapshots();
					const stored = await accountOf(account, ctx);
					if (listed.some((one) => one.name === name) || stored.snapshotsMade.some((one) => one.name === name))
						throw refuse("snapshotTaken", `a snapshot ${name} exists`);
					if (agents) {
						const theirs = stored.snapshotsMade.filter(
							(made) => made.agent && listed.some((one) => one.name === made.name),
						).length;
						if (theirs >= stored.agents.maxSnapshots)
							throw refuse(
								"agentsSnapshotsFull",
								`agents saved ${theirs} snapshots with this connection that still exist; the maximum is ${stored.agents.maxSnapshots}. Ask a person to delete one in the connection's Settings or raise the maximum`,
							);
					}
					const at = Date.now();
					// Kept before the save: an answer that is lost leaves a snapshot Pi still knows as its own.
					await store.addSnapshotMade({ thing: account, made: { name, id: "", at, agent: agents } }, ctx);
					try {
						const saved = await api.saveSnapshot(id, name);
						await store.addSnapshotMade({ thing: account, made: { name, id: saved.id, at, agent: agents } }, ctx);
					} catch (error) {
						// The save may have happened: the name was free a moment ago, so a snapshot of it now is this one.
						// Only boxd's "no such snapshot" drops the entry; any other failure keeps it (its id unknown).
						const there = await api.snapshot(name).then(
							(found) => found,
							(lookup: unknown) => (problemOf(lookup).code === "notFound" ? null : undefined),
						);
						if (there === null) await store.removeSnapshotMade({ thing: account, name }, ctx);
						else if (there !== undefined)
							await store.addSnapshotMade(
								{ thing: account, made: { name, id: there.id, at, agent: agents } },
								ctx,
							);
						if (there === null || there === undefined) throw error;
					}
					// Saving, before the turn ends: a second save of this machine sees it.
					await setMachine(thing, { snapshot: { name, status: "saving", at, problem: null } }, await live.promise);
					return at;
				});
				followSave(thing, machine.account, name, started);
				return null;
			},
			snapshotDone: async ({ thing }, ctx) => {
				followAgain(thing, await machineOf(thing, ctx));
				const follow = snapshotFollows.get(thing);
				if (follow !== undefined) await Promise.race([follow, untilAborted(ctx)]);
				return (await machineOf(thing, ctx)).snapshot?.status ?? "none";
			},
			deleteSnapshot: async ({ account, name }, ctx) => {
				const stored = await accountOf(account, ctx);
				const made = stored.snapshotsMade.find((one) => one.name === name);
				if (made === undefined) throw refuse("notOurSnapshot", `snapshot ${name} was not saved by this Pi`);
				const api = await apiOf(account, ctx);
				const now = await api.snapshot(name).catch((error: unknown) => {
					if (problemOf(error).code === "notFound") return undefined;
					throw error;
				});
				// One whose save answer was lost has no id: it is this Pi's when boxd made it after the save began.
				const ours = made.id === "" ? now === undefined || now.createdAt >= made.at - 60_000 : now?.id === made.id;
				if (now !== undefined && !ours) throw refuse("notOurSnapshot", `snapshot ${name} at boxd is another one`);
				if (now !== undefined) await api.deleteSnapshot(name);
				await store.removeSnapshotMade({ thing: account, name }, ctx);
				return null;
			},
			create: async ({ thing }, ctx) => {
				await createRecorded(thing, ctx);
				return null;
			},
			retryCreate: async ({ thing }, ctx) => {
				const machine = await machineOf(thing, ctx);
				if (machine.phase !== "failed") return null;
				await setMachine(thing, { phase: "creating", problem: null }, ctx);
				await createRecorded(thing, ctx, true);
				return null;
			},
			refresh: async ({ thing }, ctx) => {
				const machine = await machineOf(thing, ctx);
				if (machine.boxd === null) return null;
				try {
					const facts = await (await apiOf(machine.account, ctx)).get(machine.boxd.id);
					await setMachine(
						thing,
						{
							boxd: { id: facts.id, name: facts.name, region: facts.region, status: facts.status },
							hibernateAfter: facts.hibernateAfter,
							problem: null,
						},
						ctx,
					);
				} catch (error) {
					await report(thing, machine.account, error, ctx);
					throw error;
				}
				return null;
			},
			hibernate: async ({ thing }, ctx) => {
				const machine = await machineOf(thing, ctx);
				if (machine.boxd === null || machine.phase !== "ready") return null;
				relay.value.closeMachine(thing);
				await reconnectMachine(thing, ctx);
				const api = await apiOf(machine.account, ctx);
				await api.hibernate(machine.boxd.id);
				await setMachine(thing, { boxd: { ...machine.boxd, status: "hibernated" } }, ctx);
				return null;
			},
			deleteOnBoxd: async ({ thing, name }, ctx) => {
				const machine = await machineOf(thing, ctx);
				if (machine.origin !== "created") throw refuse("notCreated", "only machines the plugin created");
				if (machine.boxd === null) return null;
				// Marked deleted but not gone at boxd (a delete cut short): it may be deleted again.
				if (machine.phase === "deleted" && machine.boxd.status === "destroyed") return null;
				if (name !== machine.boxd.name) throw refuse("wrongName", "the name typed is not the machine's");
				const api = await apiOf(machine.account, ctx);
				// Checked again at boxd: the machine of this id was made for this thing. The id is the one the create
				// made or found by its name and label, never a fork's or a snapshot machine's.
				const facts = await api.get(machine.boxd.id);
				if (facts.labels[THING_LABEL] !== thing)
					throw refuse("notCreated", "the machine's label names another thing");
				// Marked first, so no connection opens (and wakes it) between here and the delete.
				await setMachine(thing, { phase: "deleted", problem: null }, ctx);
				relay.value.revokeMachine(thing);
				await reconnectMachine(thing, ctx);
				try {
					await api.delete(machine.boxd.id);
				} catch (error) {
					// Under the object's own context: a caller gone meanwhile must not leave it marked deleted.
					await setMachine(thing, { phase: machine.phase, problem: problemFor(error) }, await live.promise);
					throw error;
				}
				const own = await live.promise;
				await setMachine(thing, { boxd: { ...machine.boxd, status: "destroyed" } }, own);
				// Its address went with it.
				await previewTurn(thing, () => previewRecord(thing, own).write(null));
				return null;
			},
			forgetAccount: async ({ thing }, ctx) => {
				const kept = clients.get(thing);
				clients.delete(thing);
				if (kept !== undefined) void kept.api.close();
				for (const machine of machinesOf.get(thing) ?? []) relay.value.closeMachine(machine);
				machinesOf.delete(thing);
				await store.clearAccount({ thing }, ctx);
				return null;
			},
			forgetMachine: async ({ thing }, ctx) => {
				const fresh = justMade.get(thing);
				justMade.delete(thing);
				if (fresh !== undefined) deleteOrphan(fresh.api, fresh.made);
				else if ((await store.machines.get(thing, ctx))?.phase === "creating") abandoned.add(thing);
				relay.value.revokeMachine(thing);
				for (const [key, ticket] of [...tickets]) if (ticket.machine === thing) release(key);
				for (const seen of machinesOf.values()) seen.delete(thing);
				// Its address back as it was: nothing in Pi could close the preview any more. A passing failure (boxd not
				// reachable now) throws, so Pi runs this again; a lasting one (the key refused) is logged and let go.
				await previewTurn(thing, () => previewClose(thing, ctx)).catch((error: unknown) => {
					if (passing(error)) throw error;
					log(`boxd: closing the preview of ${thing} failed: ${String(error)}`);
				});
				await store.clearMachine({ thing }, ctx);
				return null;
			},
			boxdIdOf: async ({ machine }, ctx) => boxdIdIn(await machineOf(machine, ctx)),
			previewOpen: async ({ thing, ...request }, ctx) =>
				previewTurn(thing, async () =>
					previewView(await openPreview(await previewParts(thing, ctx), { ...request, public: request.public })),
				),
			previewClose: async ({ thing }, ctx) => {
				await previewTurn(thing, () => previewClose(thing, ctx));
				return null;
			},
			previewCheck: async ({ thing }, ctx) => {
				const parts = await previewParts(thing, ctx);
				const preview = await parts.read();
				if (preview === null) return { listening: "unknown", answer: null, details: "no preview" };
				// The gate put right in the machine's preview turn: never beside an open, a close or a switch.
				let key: string | undefined;
				if (preview.private) {
					try {
						key = await previewTurn(thing, async () => {
							const now = await parts.read();
							if (now === null || !now.private || now.port !== preview.port) return undefined;
							await parts.wake();
							return keyOf(parts, now);
						});
					} catch (error) {
						return {
							listening: "unknown",
							answer: null,
							details: error instanceof Error ? error.message : String(error),
						};
					}
					if (key === undefined) return { listening: "unknown", answer: null, details: "the preview changed" };
				}
				const found = await checkPreview(parts, preview, options.fetch ?? fetch, key);
				// The app's title for the panel's tab, kept with the preview while it is the same one.
				const title = found.answer?.title ?? "";
				if (title !== "" && title !== preview.title) {
					const now = await parts.read();
					if (now !== null && now.port === preview.port && now.at === preview.at)
						await parts.write({ ...now, title });
				}
				return found;
			},
			previewPorts: async ({ thing }, ctx) => {
				const parts = await previewParts(thing, ctx);
				await parts.wake();
				return listeningPorts(parts.api, parts.id);
			},
			previewStatus: async ({ thing }, ctx) => {
				const machine = await machineOf(thing, ctx);
				const id = boxdIdIn(machine);
				return (await (await apiOf(machine.account, ctx)).get(id)).status;
			},
			previewLink: async ({ thing, fresh }, ctx) =>
				previewTurn(thing, async () => linkOf(await previewParts(thing, ctx), fresh)),
			previewSetPublic: async ({ thing, public: open }, ctx) =>
				previewTurn(thing, async () => previewView(await setPreviewPublic(await previewParts(thing, ctx), open))),
			previewWake: async ({ thing }, ctx) => {
				await (await previewParts(thing, ctx)).wake();
				return null;
			},
			target: async ({ machine, holder }, ctx) => {
				const found = await store.machines.get(machine, ctx);
				if (found === undefined) throw new Error(`boxd: no machine ${machine}`);
				const key =
					holder.kind === "server" ? `${machine} server` : `${machine} ${holder.workspace} ${holder.session}`;
				let ticket = tickets.get(key);
				if (ticket === undefined) {
					const own = await live.promise;
					const work =
						holder.kind === "server"
							? undefined
							: await own.get(BoxdHolder, { workspace: holder.workspace, machine, session: holder.session });
					ticket = { key, machine, work };
					tickets.set(key, ticket);
					if (work !== undefined) {
						const stop = new AbortController();
						stops.set(key, stop);
						void follow(ticket, work, withAbortSignal(stop.signal, own));
					}
				}
				return relay.value.issue(ticket);
			},
		};
	});
}

/**
 * A fork of `source`: boxd refuses one while the source is going to sleep, so then it waits until the source sleeps
 * (never waking it) and forks once more.
 */
export async function forkSettled(
	api: BoxdApi,
	source: string,
	params: Parameters<BoxdApi["fork"]>[1],
	waitMs = 90_000,
	stepMs = 2_000,
): Promise<BoxdMachineInfo> {
	try {
		return await api.fork(source, params);
	} catch (error) {
		const problem = problemOf(error);
		if (problem.code !== "conflict" || !/hibernat/i.test(problem.details)) throw error;
		for (const end = Date.now() + waitMs; Date.now() < end; ) {
			await new Promise((resolve) => setTimeout(resolve, stepMs));
			if ((await api.get(source)).status === "hibernated") break;
		}
		return api.fork(source, params);
	}
}

/** Whether a failure may pass (boxd not reachable or busy now): what is worth trying again. */
function passing(error: unknown): boolean {
	if (!(error instanceof BoxdProblem)) return false;
	return error.code === "timedOut" || error.code === "unreachable" || error.code === "rateLimited";
}

/**
 * The id boxd gave `machine`, the one its streams open on; refused while it is being created, after a failed create
 * and once deleted. Set by its create or attach; a retried create may set another, but never once it is ready.
 */
function boxdIdIn(machine: StoredMachine): string {
	if (machine.phase === "creating") throw refuse("stillCreating", "the machine is being created");
	if (machine.phase === "failed") throw refuse("createFailed", "the create failed");
	if (machine.phase === "deleted" || machine.boxd === null)
		throw refuse("deletedOnBoxd", "the machine was deleted at boxd");
	return machine.boxd.id;
}

/** Whether `answers` (a caller's, by thing) make `machine` a boxd machine `caller` may work on. */
export function works(
	answers: Readonly<Record<string, { readonly kind: string; readonly ticks: readonly string[] }>>,
	machine: string,
	caller: Caller,
): boolean {
	// `machine` may be a caller's text: an inherited property of the answers object is no answer.
	const answer = Object.hasOwn(answers, machine) ? answers[machine] : undefined;
	return answer?.kind === BoxdMachine.name && machineAvailable(caller, answer);
}

/** Whether two problems say the same. */
function sameProblem(a: Problem | null, b: Problem | null): boolean {
	return JSON.stringify(a) === JSON.stringify(b);
}

/** Keys people staged, each under a one-time handle: see the file's head. */
export class Staging {
	readonly #entries = new Map<
		string,
		{
			readonly person: string;
			readonly use: string;
			readonly key: Uint8Array;
			readonly timer: ReturnType<typeof setTimeout>;
		}
	>();

	/** Stages `key` for `person`'s `use` (a draft), replacing the one waiting for it; its handle. */
	put(person: string, use: string, key: string): string {
		for (const [handle, entry] of this.#entries) if (entry.person === person && entry.use === use) this.#drop(handle);
		const waiting = [...this.#entries.values()].filter((entry) => entry.person === person).length;
		if (waiting >= MAX_STAGED) throw refuse("tooManyStaged", "too many staged keys");
		const handle = randomBytes(16).toString("hex");
		const timer = setTimeout(() => this.#drop(handle), STAGED_MS);
		timer.unref?.();
		this.#entries.set(handle, { person, use, key: new TextEncoder().encode(key), timer });
		return handle;
	}

	/** A copy of `person`'s key under `handle`, kept; refused when gone or another's. */
	peek(person: string, handle: string): Uint8Array {
		const entry = this.#entries.get(handle);
		if (entry === undefined || entry.person !== person) throw refuse("staleKey", "no such staged key");
		return entry.key.slice();
	}

	/** `person`'s key under `handle`, taken (the caller zeroes it); refused when gone or another's. */
	take(person: string, handle: string): Uint8Array {
		const key = this.peek(person, handle);
		this.#drop(handle);
		return key;
	}

	/** Drops every staged key, zeroed. */
	close(): void {
		for (const handle of [...this.#entries.keys()]) this.#drop(handle);
	}

	#drop(handle: string): void {
		const entry = this.#entries.get(handle);
		if (entry === undefined) return;
		clearTimeout(entry.timer);
		entry.key.fill(0);
		this.#entries.delete(handle);
	}
}

/** Refuses a person who may not make connections in `workspace` (a make's draft) or holds no Edit on `account`. */
export function checkDraft(
	answer: { readonly makes?: readonly string[]; readonly ticks: readonly string[]; readonly kind: string } | undefined,
	account: string,
): void {
	if (account === "") {
		if (answer?.makes?.includes(BoxdAccount.name) !== true)
			throw forbidden("boxd: may not make connections here", { message: messages.message("noMake") });
	} else if (answer?.kind !== BoxdAccount.name || !answer.ticks.includes("edit"))
		throw forbidden("boxd: may not change this connection", { message: messages.message("noEdit") });
}
