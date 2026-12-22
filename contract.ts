// The plugin's contract (data only: every facet imports it). Two kinds:
// - `boxd.machines.account`: a boxd connection, configuration: the API key (in Pi's vault, never shown again), the org
//   and the region. Edit gives its settings, its last problem, Test connection and changing the key.
// - `boxd.machines.machine`: a boxd machine as a Pi machine (`pi.environments.machine`): attached (an existing machine
//   picked by id) or created by the plugin (isolated, labelled, with a size, an idle hibernation and an optional
//   delete-after). Edit gives its facts and settings; Delete on boxd (people, Admin) deletes a machine the plugin
//   created, by its id, after the person typed its name.
// A make hands over a key only as the one-time handle the person's draft staged it under, never the key itself.

import {
	admin,
	arr,
	bool,
	editor,
	type IdOf,
	int,
	lit,
	MessageSchema,
	method,
	nul,
	obj,
	oneOf,
	opt,
	Problem,
	Server,
	type Static,
	str,
	union,
	viewer,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { messages } from "./messages.ts";
import { machinesPlugin } from "./plugin.ts";

// The plugin's message catalog, for translations.
export { messages } from "./messages.ts";

/** A key staged in the person's draft: a one-time handle, never the key. */
export const KeyHandle = str({ min: 1, max: 100 });

/** A snapshot's name at boxd. */
export const SnapshotName = str({ min: 1, max: 63, pattern: "^[A-Za-z0-9][A-Za-z0-9._-]*$" });

/** A machine size, as boxd sells them: vCPUs and memory. */
export const MachineSize = oneOf("1x4", "2x8", "4x16", "8x32");

/** A machine size (see `MachineSize`). */
export type MachineSize = Static<typeof MachineSize>;

/** A boxd org's name (`""`: the key's own machines). */
export const OrgName = str({ max: 100, pattern: "^[A-Za-z0-9._-]*$" });

/** A boxd region (`fra`, `nyc`, ...; `""`: boxd's default). */
export const RegionName = str({ max: 20, pattern: "^[a-z0-9-]*$" });

/** What a boxd connection's make hands over: the staged key, the org and the region. */
export const AccountInput = obj({ key: KeyHandle, org: OrgName, region: RegionName });

/** What a boxd connection's make hands over (see `AccountInput`). */
export type AccountInput = Static<typeof AccountInput>;

/** One step of Test connection, as the page lists it. */
export const TestStep = obj({
	step: oneOf("key", "org", "machines"),
	ok: bool(),
	message: MessageSchema,
	/** boxd's own words when it failed (`""`: none). Never a key. */
	details: str(),
});

/** What Test connection found: each step in order, and whether all passed. */
export const TestResult = obj({ ok: bool(), steps: arr(TestStep) });

/** What Test connection found (see `TestResult`). */
export type TestResult = Static<typeof TestResult>;

/**
 * Whether a session's agents may create machines with a connection, and within what: at most `max` machines agents
 * made that still exist, of at most `size`, deleted after `deleteAfterHours` (none: never). They are always isolated
 * and always hibernate when idle.
 */
export const AgentLimits = obj({
	on: bool(),
	max: int({ min: 1, max: 50 }),
	size: MachineSize,
	deleteAfterHours: union([int({ min: 1, max: 8_760 }), nul()]),
	/** The most snapshots agents saved with it that exist at once. */
	maxSnapshots: int({ min: 0, max: 50 }),
});

/** What agents may create (see `AgentLimits`). */
export type AgentLimits = Static<typeof AgentLimits>;

/**
 * Agents may create nothing until a person switches it on; then 3 machines of 2 vCPU / 8 GB, each for 24 hours, and 3
 * snapshots.
 */
export const AGENT_LIMITS_DEFAULT: AgentLimits = {
	on: false,
	max: 3,
	size: "2x8",
	deleteAfterHours: 24,
	maxSnapshots: 3,
};

/** A snapshot of the connection's org, as Settings and the make list it: `mine` when this Pi saved it. */
export const ListedSnapshot = obj({
	name: str(),
	status: str(),
	sizeBytes: int(),
	createdAt: int(),
	storage: str(),
	mine: bool(),
});

/** A listed snapshot (see `ListedSnapshot`). */
export type ListedSnapshot = Static<typeof ListedSnapshot>;

/** A machine agents made with a connection, as Settings lists it. */
export const AgentMachine = obj({ thing: str(), name: str(), session: str(), at: int() });

/**
 * A boxd connection: an API key kept in Pi's vault, the org whose machines it reaches and the region they are in.
 * Read (people, Viewer) sees its org and region; Edit (people, Editor) sees when the key was saved and the last
 * problem, runs Test connection and changes the key, org or region.
 */
export const BoxdAccount = machinesPlugin.thing("account", {
	version: 1,
	make: { atLeast: editor, for: "people" },
	state: {
		org: str(),
		region: str(),
		/** When the key in the vault was saved (ms since the epoch). The key itself is never shown. */
		keySavedAt: int(),
		problem: union([Problem, nul()]),
		/** What agents may create with it. */
		agents: AgentLimits,
	},
	methods: {
		/** Sets what agents may create with it. */
		setAgents: method(AgentLimits, nul()),
		/** The machines agents made with it that still exist at boxd (they count against `agents.max`). */
		agentMachines: method(undefined, arr(AgentMachine)),
		/** The org's snapshots in the region, newest first. */
		snapshots: method(undefined, arr(ListedSnapshot)),
		/** Deletes a snapshot this Pi saved, at boxd; `name` is typed by the person. Others are refused. */
		deleteSnapshot: method(obj({ name: SnapshotName }), nul()),
		/** Replaces the key with a staged one. Machines reconnect with it. */
		setKey: method(obj({ key: KeyHandle }), nul()),
		/** Changes the org and region. Machines reconnect. */
		setPlace: method(obj({ org: OrgName, region: RegionName }), nul()),
		/** Tests the saved key, org and region against boxd now. */
		test: method(undefined, TestResult),
	},
	ticks: {
		read: { label: messages.message("tickRead"), for: "people", gives: ["org", "region"], atLeast: viewer },
		edit: {
			label: messages.message("tickEdit"),
			for: "people",
			gives: [
				"read",
				"keySavedAt",
				"problem",
				"setKey",
				"setPlace",
				"test",
				"agents",
				"setAgents",
				"agentMachines",
				"snapshots",
			],
			atLeast: editor,
		},
		removeSnapshot: {
			label: messages.message("tickRemoveSnapshot"),
			for: "people",
			gives: ["edit", "deleteSnapshot"],
			atLeast: admin,
		},
	},
	input: AccountInput,
});

/** A boxd connection's id. */
export type BoxdAccountId = IdOf<typeof BoxdAccount>;

/** A boxd connection's id as a schema. */
export const BoxdAccountId = str<BoxdAccountId>({ min: 1, max: 200 });

/**
 * What a machine the plugin creates is made with: its size, the minutes it may be idle before boxd hibernates it
 * (0: never) and the hours after which boxd deletes it (none: never).
 */
export const CreateSettings = obj({
	size: MachineSize,
	hibernateAfterMinutes: int({ min: 0, max: 10_080 }),
	deleteAfterHours: opt(int({ min: 1, max: 8_760 })),
});

/** What a machine the plugin creates is made with (see `CreateSettings`). */
export type CreateSettings = Static<typeof CreateSettings>;

/** A boxd machine's id. */
export const BoxdId = str({ min: 1, max: 100, pattern: "^[A-Za-z0-9-]+$" });

/** A machine thing's id, for a fork's source (`BoxdMachineId` comes later in this file). */
const SourceId = str({ min: 1, max: 200 });

/**
 * What a machine's make hands over: the connection, and the machine to attach by its boxd id, the settings of one to
 * create, the machine thing to fork (its connection's; the fork gets the source's hibernate time, and is deleted after
 * `deleteAfterHours`, none: never), or the snapshot to make one from.
 */
export const MachineInput = union([
	obj({ kind: lit("attach"), account: BoxdAccountId, machine: BoxdId }),
	obj({ kind: lit("create"), account: BoxdAccountId, settings: CreateSettings }),
	obj({
		kind: lit("fork"),
		account: BoxdAccountId,
		source: SourceId,
		deleteAfterHours: opt(int({ min: 1, max: 8_760 })),
		/** The person was asked and said yes: needed for a machine Pi didn't create. */
		attached: opt(bool()),
	}),
	obj({
		kind: lit("snapshot"),
		account: BoxdAccountId,
		snapshot: SnapshotName,
		hibernateAfterMinutes: int({ min: 0, max: 10_080 }),
		deleteAfterHours: opt(int({ min: 1, max: 8_760 })),
	}),
]);

/** What a machine's make hands over (see `MachineInput`). */
export type MachineInput = Static<typeof MachineInput>;

/** The boxd machine behind a machine thing, as last seen: its id, name, region and status at boxd. */
export const BoxdFacts = obj({ id: str(), name: str(), region: str(), status: str() });

/** The boxd machine behind a machine thing (see `BoxdFacts`). */
export type BoxdFacts = Static<typeof BoxdFacts>;

/** A request's id: the same id again answers the first request's result. */
export const RequestId = str({ min: 8, max: 200 });

/** A machine thing made by a fork or a create: its id, the boxd name planned, where it is and its last problem. */
export const MadeMachine = obj({ machine: str(), name: str(), phase: str(), problem: str() });

/** A made machine (see `MadeMachine`). */
export type MadeMachine = Static<typeof MadeMachine>;

/** What agents may make with a connection, and what they made with it that still exists. */
export const AgentView = obj({
	on: bool(),
	max: int(),
	maxSnapshots: int(),
	size: str(),
	deleteAfterHours: union([int(), nul()]),
	made: arr(obj({ machine: str(), name: str(), session: str() })),
	snapshots: arr(obj({ name: str(), status: str(), createdAt: int() })),
});

/** Who made a machine thing: a person, or a session's agents (with their tool). */
export const MadeBy = union([obj({ kind: lit("person") }), obj({ kind: lit("agent"), session: str() })]);

/** Who made a machine thing (see `MadeBy`). */
export type MadeBy = Static<typeof MadeBy>;

/**
 * What a machine came from when it is a copy: a fork of machine `name`, or a machine made from snapshot `name`. Its
 * programs came along: `listening` are the ports something listened on in it right after (`null`: not read).
 */
export const CopiedFrom = obj({
	kind: oneOf("fork", "snapshot"),
	name: str(),
	listening: union([arr(obj({ port: int({ min: 1, max: 65535 }), loopback: bool() })), nul()]),
	/** Its idle minutes before boxd hibernates it (0: never), and the hours after which boxd deletes it (`null`: never). */
	hibernateAfterMinutes: int(),
	deleteAfterHours: union([int(), nul()]),
	/** Its address answers nothing: its source had a private preview, and an app here listens where boxd would find it. */
	closed: bool(),
});

/** What a machine came from (see `CopiedFrom`). */
export type CopiedFrom = Static<typeof CopiedFrom>;

/** A snapshot being saved from a machine, or the last one: its name, where it is, when it started, its problem. */
export const SnapshotSave = obj({
	name: str(),
	status: oneOf("saving", "ready", "failed"),
	at: int(),
	problem: union([Problem, nul()]),
});

/** A snapshot being saved (see `SnapshotSave`). */
export type SnapshotSave = Static<typeof SnapshotSave>;

/**
 * Where a machine thing is: `creating` (the plugin is creating it at boxd), `ready`, `failed` (the create failed:
 * `retryCreate` tries again), `deleted` (deleted on boxd through this thing, or gone from boxd).
 */
export const MachinePhase = oneOf("creating", "ready", "failed", "deleted");

/**
 * A boxd machine as a Pi machine. Edit (people, Editor) gives its connection, how it came (attached or created), its
 * boxd facts, its settings, where it is, the last problem, Refresh, Hibernate now and Try again (a failed create).
 * Delete on boxd (people, Admin) deletes a created machine at boxd by its id, once the person typed its name.
 */
export const BoxdMachine = machinesPlugin.thing("machine", {
	implements: Machine,
	version: 1,
	make: { atLeast: editor, for: "people" },
	state: {
		account: str(),
		origin: oneOf("attached", "created"),
		boxd: union([BoxdFacts, nul()]),
		settings: union([CreateSettings, nul()]),
		phase: MachinePhase,
		problem: union([Problem, nul()]),
		/** Who made it (`null`: attached, or made before this was kept). */
		madeBy: union([MadeBy, nul()]),
		/** What it is a copy of (`null`: none). */
		copiedFrom: union([CopiedFrom, nul()]),
		/** The snapshot being saved from it, or the last one (`null`: none). */
		snapshot: union([SnapshotSave, nul()]),
	},
	methods: {
		/**
		 * Saves a snapshot of the machine at boxd under `name`, waking it first; `snapshot` follows it until it is
		 * ready. A snapshot holds the machine's memory and files, secrets included.
		 */
		saveSnapshot: method(obj({ name: SnapshotName }), nul()),
		/**
		 * Forks the machine at boxd into a new machine thing at its place, made by this person: its memory, disk and
		 * running programs come along; it is isolated, gets the machine's hibernate time and is deleted after
		 * `deleteAfterHours` (none: never). A machine Pi didn't create needs `attached` (the person was asked). The same
		 * `request` again answers the first one's machine.
		 */
		fork: method(
			obj({ request: RequestId, deleteAfterHours: opt(int({ min: 1, max: 8_760 })), attached: bool() }),
			MadeMachine,
		),
		/** Agents: a fork of this machine, within the connection's limits for agents. */
		agentFork: method(obj({ request: RequestId }), MadeMachine),
		/** Agents: a new machine with this machine's connection, within its limits for agents. */
		agentCreate: method(
			obj({
				request: RequestId,
				size: opt(MachineSize),
				hibernateAfterMinutes: opt(int({ min: 1, max: 10_080 })),
			}),
			MadeMachine,
		),
		/** Agents: saves a snapshot of this machine and waits until it is ready. */
		agentSnapshot: method(obj({ name: SnapshotName }), obj({ name: str(), status: str() })),
		/** Agents: what they may make with this machine's connection, and what they made that still exists. */
		agentList: method(undefined, AgentView),
		/** Reads the machine's facts from boxd now. */
		refresh: method(undefined, nul()),
		/** Hibernates the machine at boxd now (its connection closes; the next use wakes it). */
		hibernate: method(undefined, nul()),
		/** Tries a failed create again. */
		retryCreate: method(undefined, nul()),
		/** Deletes a machine the plugin created, at boxd, by its id; `name` must be its name. */
		deleteOnBoxd: method(obj({ name: str({ min: 1, max: 200 }) }), nul()),
	},
	ticks: {
		edit: {
			label: messages.message("tickEdit"),
			for: "people",
			gives: [
				"account",
				"origin",
				"boxd",
				"settings",
				"phase",
				"problem",
				"madeBy",
				"copiedFrom",
				"snapshot",
				"saveSnapshot",
				"fork",
				"refresh",
				"hibernate",
				"retryCreate",
			],
			atLeast: editor,
		},
		remove: {
			label: messages.message("tickRemove"),
			for: "people",
			gives: ["edit", "deleteOnBoxd"],
			atLeast: admin,
		},
		agents: {
			label: messages.message("tickAgents"),
			for: "agents",
			gives: ["agentFork", "agentCreate", "agentSnapshot", "agentList"],
			atLeast: viewer,
		},
	},
	input: MachineInput,
});

/** A boxd machine thing's id. */
export type BoxdMachineId = IdOf<typeof BoxdMachine>;

/** A boxd machine thing's id as a schema. */
export const BoxdMachineId = str<BoxdMachineId>({ min: 1, max: 200 });

/** A machine of the account as the attach list shows it. */
export const ListedMachine = obj({
	id: str(),
	name: str(),
	status: str(),
	region: str(),
	isolated: bool(),
});

/** A connection the draft serves: `""` for a new one (a make), else the connection's id. */
export const DraftAccount = str<BoxdAccountId | "">({ max: 200 });

/**
 * A person's draft of a boxd connection, on their page: of a make in `workspace` (`account` `""`) or of connection
 * `account`'s Settings and of machines made with it. Keys staged for it (each under a one-time handle, kept a while on
 * the server, then dropped), Test connection, and the connection's machines for attaching one. For a person who may
 * make connections in `workspace` (a make) or holds Edit on `account`.
 */
export const BoxdDraft = machinesPlugin.remote("draft", {
	version: 1,
	params: { workspace: WorkspaceId, account: DraftAccount },
	hostAddress: () => Server(),
	admission: obj({}),
	methods: {
		/** Stages an API key for this draft, replacing its last one; its handle. */
		stageKey: method(obj({ key: str({ min: 8, max: 500 }) }), KeyHandle),
		/** Tests a staged key (`key`) or the connection's saved one (none) with `org` and `region`. */
		test: method(obj({ key: opt(KeyHandle), org: OrgName, region: RegionName }), TestResult),
		/** The connection's machines at boxd, for attaching one (refused for a make's draft). */
		machines: method(undefined, arr(ListedMachine)),
		/** The org's snapshots, to make a machine from one (refused for a make's draft). */
		snapshots: method(undefined, arr(ListedSnapshot)),
	},
});

/** Where a session's worker reaches a machine through the server: the relay's socket and its ticket. */
export const BoxdTarget = obj({ socket: str(), ticket: str() });

/**
 * A session's worker's way to its boxd machines: for the session's agent with Work on `machine` in `workspace` (the
 * machine rule), `target` answers the server's relay, which opens each of the worker's connections with the key.
 */
export const BoxdTargets = machinesPlugin.remote("targets", {
	version: 1,
	params: { workspace: WorkspaceId, machine: BoxdMachineId },
	hostAddress: () => Server(),
	admission: obj({}),
	methods: { target: method(undefined, BoxdTarget) },
});

/** Who opened a machine's preview: a person (in the Preview panel or Settings), or a session's agents with their tool. */
export const PreviewBy = union([
	obj({ kind: lit("person"), person: str() }),
	obj({ kind: lit("agent"), session: str(), conversation: str() }),
]);

/** Who opened a machine's preview (see `PreviewBy`). */
export type PreviewBy = Static<typeof PreviewBy>;

/**
 * A machine's preview as pages see it: the port its main address reaches, the address (`https://<domain>`), whether
 * boxd asks visitors to sign in, whether it is private (behind the preview's gate: only its private link opens it;
 * else, without a sign-in, anyone with the address opens it), who opened it.
 */
export const PreviewView = obj({
	port: int({ min: 1, max: 65535 }),
	url: str(),
	signIn: bool(),
	private: bool(),
	/** The session's agents asked to make it public: the panel asks the person. */
	askPublic: bool(),
	opened: PreviewBy,
	/** The name the opener gave (`""`: none): the panel's tab shows it, else the app's title, else the port. */
	name: str(),
	/** The app's page title as the last check read it (`""`: none known). */
	title: str(),
	/** When it was opened, in milliseconds since the epoch. */
	at: int(),
});

/** A port something listens on, on the machine: on every address, or on 127.0.0.1 alone (`loopback`). */
export const ListeningPort = obj({ port: int({ min: 1, max: 65535 }), loopback: bool() });

/** A port something listens on (see `ListeningPort`). */
export type ListeningPort = Static<typeof ListeningPort>;

/** A machine's preview (see `PreviewView`). */
export type PreviewView = Static<typeof PreviewView>;

/**
 * What a check of a preview found: whether something listens on the port (`no`, only on the machine itself:
 * `loopback`, `yes`, or `unknown`), and what the address answered (`null`: no answer): its status, whether the app
 * lets a page show it in a frame, whether boxd asked for a sign-in or showed its bot check.
 */
export const PreviewCheck = obj({
	listening: oneOf("no", "loopback", "yes", "unknown"),
	answer: union([obj({ status: int(), framable: bool(), signIn: bool(), challenge: bool(), title: str() }), nul()]),
	details: str(),
});

/** What a check of a preview found (see `PreviewCheck`). */
export type PreviewCheck = Static<typeof PreviewCheck>;

/**
 * A boxd machine's preview, for a person with Edit on `machine` at `workspace` (the right to change the machine):
 * the preview now (`null`: none), whether the machine was attached (a preview changes a setting of a machine Pi didn't
 * make, so the page asks first), and opening, closing, checking and waking. Opening a port while another is previewed
 * needs `replace` (one port at a time: the main address). `asleep`: boxd says the machine sleeps (read every 20 s while
 * held, from boxd's API, which wakes nothing; `null` until the first read), so the page shows its own Wake instead of boxd's browser check.
 */
export const BoxdPreviews = machinesPlugin.remote("preview", {
	// 2: private previews.
	version: 2,
	params: { workspace: WorkspaceId, machine: BoxdMachineId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: { preview: union([PreviewView, nul()]), attached: bool(), name: str(), asleep: union([bool(), nul()]) },
	methods: {
		open: method(obj({ port: int({ min: 1, max: 65535 }), attached: bool(), replace: bool() }), PreviewView),
		close: method(undefined, nul()),
		check: method(undefined, PreviewCheck),
		wake: method(undefined, nul()),
		/** The ports something listens on now, read once (well-known system ports left out). */
		ports: method(undefined, arr(ListeningPort)),
		/** A private preview's link (its key after `#`), for this page only: never in a transcript or a tool's answer. */
		link: method(undefined, str()),
		/** Replaces the private preview's key: the old link and every page opened with it stop working. Answers the new link. */
		newLink: method(undefined, str()),
		/** Makes the preview public (an open link) or private (a new key); also answers an agent's ask. */
		setPublic: method(obj({ public: bool() }), PreviewView),
	},
});
