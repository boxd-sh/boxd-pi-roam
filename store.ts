// The plugin's store: each boxd connection's and each machine thing's own data, one document per thing keyed by its
// id. Read by key, never listed. It checks no caller: `BoxdAccess` is its one writer. No key ever reaches it, only the
// vault's token for it.

import {
	arr,
	bool,
	type FacetHost,
	int,
	keyed,
	lit,
	method,
	nul,
	obj,
	oneOf,
	opt,
	type PiRoamPrincipal,
	Problem,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import {
	AGENT_LIMITS_DEFAULT,
	AgentLimits,
	BoxdAccountId,
	BoxdFacts,
	BoxdMachineId,
	CreateSettings,
	ListeningPort,
	MachinePhase,
	MadeBy,
	PreviewBy,
	SnapshotSave,
} from "./contract.ts";
import { machinesPlugin } from "./plugin.ts";

/** A machine agents made with a connection, as its ledger keeps it (`boxd` `""` until boxd made it). */
const AgentMade = obj({ thing: str(), boxd: str(), name: str(), session: str(), at: int() });

/**
 * A snapshot this Pi saved, as a connection keeps it: `id` `""` while its save had no answer, `agent` when agents
 * saved it (they count against `agents.maxSnapshots`).
 */
const SnapshotMade = obj({ name: str(), id: str(), at: int(), agent: bool() });

/** A connection's fields a change may set alone. */
const AccountPatch = obj({
	org: opt(str()),
	region: opt(str()),
	token: opt(str()),
	keySavedAt: opt(int()),
	revision: opt(int()),
	problem: opt(union([Problem, nul()])),
	agents: opt(AgentLimits),
});

/** A connection as stored: its place, the vault's token for its key, when the key was saved, its last problem. */
const StoredAccount = obj({
	org: str(),
	region: str(),
	token: str(),
	keySavedAt: int(),
	/** Counts changes of the key and place: a client made before one is out of date. */
	revision: int(),
	problem: union([Problem, nul()]),
	/** What agents may create with it (version 2). */
	agents: AgentLimits,
	/**
	 * The machines agents made with it, kept from the make until boxd no longer has them: they count against
	 * `agents.max` while they exist, also once their thing was removed from Pi. `boxd` is `""` until boxd made it.
	 */
	agentMade: arr(AgentMade),
	/** The snapshots this Pi saved with it: the only ones it may delete. */
	snapshotsMade: arr(SnapshotMade),
});

/** A connection as stored (see `StoredAccount`). */
export type StoredAccount = Static<typeof StoredAccount>;

/** A machine thing as stored. */
const StoredMachine = obj({
	account: str(),
	origin: str(),
	boxd: union([BoxdFacts, nul()]),
	settings: union([CreateSettings, nul()]),
	phase: MachinePhase,
	problem: union([Problem, nul()]),
	/** Seconds of idleness before boxd hibernates it, as last read (0: never), for closing idle connections. */
	hibernateAfter: opt(int()),
	/** The name a machine to create gets, fixed when it is planned: every try creates or finds that name. */
	plannedName: opt(str()),
	/** The place the thing was made in (`""`: not known, made before version 2): a fork is made there too. */
	place: str(),
	/** Who made it (`null`: attached, or made before version 2). */
	madeBy: union([MadeBy, nul()]),
	/**
	 * A machine to make as a copy: a fork of boxd machine `ref`, or one from snapshot `ref`, named `name` for people,
	 * with the hibernate time and delete-after it gets, and the ports something listened on right after (`null`: not
	 * read yet).
	 */
	copy: union([
		obj({
			kind: oneOf("fork", "snapshot"),
			ref: str(),
			name: str(),
			hibernateAfter: int(),
			deleteAfterHours: opt(int()),
			listening: union([arr(ListeningPort), nul()]),
			/** Its address stays on the gate's port, where nothing answers (a private preview's app would show else). */
			closed: bool(),
		}),
		nul(),
	]),
	/** The snapshot being saved from it, or the last one. */
	snapshot: union([SnapshotSave, nul()]),
});

/** A machine thing as stored (see `StoredMachine`). */
export type StoredMachine = Static<typeof StoredMachine>;

/**
 * A machine thing's preview as stored: the port its main address was pointed at, what the address reached before the
 * first preview (a port, or `auto`: the one boxd finds), its domain, whether boxd asks for a sign-in there, who opened it
 * and when. `null`: no preview.
 */
const StoredPreview = obj({
	preview: union([
		obj({
			port: int({ min: 1, max: 65535 }),
			before: union([int({ min: 1, max: 65535 }), lit("auto")]),
			domain: str(),
			signIn: bool(),
			opened: PreviewBy,
			name: str(),
			/** The app's page title, as the last check read it (`""`: none known). */
			title: str(),
			at: int(),
			/** Behind the preview's gate (the address points at it); else an open link, or behind boxd's sign-in. */
			private: bool(),
			/** An agent asked to make it public: the panel asks the person. */
			askPublic: bool(),
		}),
		nul(),
	]),
});

/** A machine thing's preview as stored (see `StoredPreview`). */
export type StoredPreview = Static<typeof StoredPreview>;

/**
 * Every machine thing's preview, by its thing id (absent: none). Version 2: a preview gained its name, its page title
 * and when it was opened; a version 1 preview (builds before 0.1.0, never released) gets none of them known. Version
 * 3: private previews; an earlier one was an open link (or behind boxd's sign-in) and stays so, public.
 */
const Previews = machinesPlugin.document("previews", {
	schema: StoredPreview,
	version: 3,
	migrate: (old: unknown): StoredPreview => migratePreview(old),
	keyed: true,
	persist: true,
	initial: (): StoredPreview => ({ preview: null }),
	checkpointWhen: () => true,
});

/**
 * A stored preview of version 1 or 2 as version 3 stores it: what it lacks is none known, and it is not private (it
 * was opened as an open link, and stays one until a person makes it private).
 */
export function migratePreview(old: unknown): StoredPreview {
	const preview = (old as { preview?: Record<string, unknown> | null } | null)?.preview ?? null;
	if (preview === null) return { preview: null };
	return {
		preview: {
			...(preview as Omit<NonNullable<StoredPreview["preview"]>, "name" | "title" | "at" | "private" | "askPublic">),
			name: typeof preview.name === "string" ? preview.name : "",
			title: typeof preview.title === "string" ? preview.title : "",
			at: typeof preview.at === "number" ? preview.at : 0,
			private: preview.private === true,
			askPublic: preview.askPublic === true,
		},
	};
}

/** A connection stored at version 1 as version 2 stores it: agents may create nothing, none made, none saved. */
export function migrateAccount(old: unknown): StoredAccount {
	return {
		...(old as Omit<StoredAccount, "agents" | "agentMade" | "snapshotsMade">),
		agents: { ...AGENT_LIMITS_DEFAULT },
		agentMade: [],
		snapshotsMade: [],
	};
}

/** A machine thing stored at version 1 as version 2 stores it: its place, maker and copy not known. */
export function migrateMachine(old: unknown): StoredMachine {
	return {
		...(old as Omit<StoredMachine, "place" | "madeBy" | "copy" | "snapshot">),
		place: "",
		madeBy: null,
		copy: null,
		snapshot: null,
	};
}

/**
 * Every connection's data, by its thing id; absent until made. Version 2: what agents may create, the machines they
 * made, the snapshots this Pi saved.
 */
const Accounts = machinesPlugin.document("accounts", {
	schema: StoredAccount,
	version: 2,
	migrate: (old: unknown): StoredAccount => migrateAccount(old),
	keyed: true,
	persist: true,
	initial: (): StoredAccount => ({
		org: "",
		region: "",
		token: "",
		keySavedAt: 0,
		revision: 0,
		problem: null,
		agents: { ...AGENT_LIMITS_DEFAULT },
		agentMade: [],
		snapshotsMade: [],
	}),
	checkpointWhen: () => true,
});

/** Every machine thing's data, by its thing id; absent until made. Version 2: its place, maker, copy and snapshot. */
const Machines = machinesPlugin.document("machines", {
	schema: StoredMachine,
	version: 2,
	migrate: (old: unknown): StoredMachine => migrateMachine(old),
	keyed: true,
	persist: true,
	initial: (): StoredMachine => ({
		account: "",
		origin: "attached",
		boxd: null,
		settings: null,
		phase: "creating",
		problem: null,
		place: "",
		madeBy: null,
		copy: null,
		snapshot: null,
	}),
	checkpointWhen: () => true,
});

/** The plugin's data and its writes. */
export const BoxdStore = machinesPlugin.local("store", {
	// 2: previews. 3: private previews. 4: accounts and machines at version 2 (copies, agents' makes, snapshots).
	version: 4,
	params: {},
	members: {
		accounts: keyed(StoredAccount),
		machines: keyed(StoredMachine),
		previews: keyed(StoredPreview),
		/** Sets or clears (`null`) a machine thing's preview. */
		setPreview: method(obj({ thing: BoxdMachineId, preview: StoredPreview })),
		setAccount: method(obj({ thing: BoxdAccountId, account: StoredAccount })),
		/** Sets only the fields given of a connection's data, in one change: writes of other fields meanwhile stay. */
		patchAccount: method(obj({ thing: BoxdAccountId, patch: AccountPatch })),
		/** Replaces a connection's agents' ledger (its one writer takes the agents' makes one at a time). */
		setAgentMade: method(obj({ thing: BoxdAccountId, agentMade: arr(AgentMade) })),
		/** Adds a snapshot this Pi saved to a connection's list, in one change. */
		addSnapshotMade: method(obj({ thing: BoxdAccountId, made: SnapshotMade })),
		/** Removes snapshot `name` from a connection's list, in one change. */
		removeSnapshotMade: method(obj({ thing: BoxdAccountId, name: str() })),
		/** The machine things with a snapshot being saved, to follow again after a restart. */
		savingSnapshots: method(obj({}), arr(BoxdMachineId)),
		setMachine: method(obj({ thing: BoxdMachineId, machine: StoredMachine })),
		/** Removes a connection's data. Safe to repeat. */
		clearAccount: method(obj({ thing: BoxdAccountId })),
		/** Removes a machine thing's data. Safe to repeat. */
		clearMachine: method(obj({ thing: BoxdMachineId })),
		/** The machine thing other than `except` that holds boxd machine `boxd` (not deleted at boxd), or null. */
		holderOf: method(obj({ boxd: str(), except: BoxdMachineId }), union([BoxdMachineId, nul()])),
	},
});

/** Serves `BoxdStore` on `host`. */
export function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(BoxdStore, (_params, self) => {
		const accounts = self.document(Accounts);
		const machines = self.document(Machines);
		const previews = self.document(Previews);
		return {
			accounts,
			machines,
			previews,
			setPreview: async ({ thing, preview }, ctx) => {
				await previews.change(thing, (draft) => Object.assign(draft, preview), ctx);
				return null;
			},
			setAccount: async ({ thing, account }, ctx) => {
				await accounts.change(thing, (draft) => Object.assign(draft, account), ctx);
				return null;
			},
			patchAccount: async ({ thing, patch }, ctx) => {
				await accounts.change(
					thing,
					(draft) => {
						for (const [key, value] of Object.entries(patch))
							if (value !== undefined) (draft as Record<string, unknown>)[key] = value;
					},
					ctx,
				);
				return null;
			},
			setAgentMade: async ({ thing, agentMade }, ctx) => {
				await accounts.change(
					thing,
					(draft) => {
						draft.agentMade = agentMade;
					},
					ctx,
				);
				return null;
			},
			addSnapshotMade: async ({ thing, made }, ctx) => {
				await accounts.change(
					thing,
					(draft) => {
						draft.snapshotsMade = [...draft.snapshotsMade.filter((one) => one.name !== made.name), made];
					},
					ctx,
				);
				return null;
			},
			removeSnapshotMade: async ({ thing, name }, ctx) => {
				await accounts.change(
					thing,
					(draft) => {
						draft.snapshotsMade = draft.snapshotsMade.filter((one) => one.name !== name);
					},
					ctx,
				);
				return null;
			},
			savingSnapshots: async (_args, ctx) => {
				const saving: BoxdMachineId[] = [];
				for await (const thing of machines.keys(ctx))
					if ((await machines.get(thing, ctx))?.snapshot?.status === "saving") saving.push(thing as BoxdMachineId);
				return saving;
			},
			setMachine: async ({ thing, machine }, ctx) => {
				await machines.change(
					thing,
					(draft) => {
						Object.assign(draft, machine);
						if (machine.hibernateAfter === undefined) delete draft.hibernateAfter;
					},
					ctx,
				);
				return null;
			},
			clearAccount: async ({ thing }, ctx) => {
				await accounts.retire(thing, ctx);
				return null;
			},
			clearMachine: async ({ thing }, ctx) => {
				await machines.retire(thing, ctx);
				await previews.retire(thing, ctx);
				return null;
			},
			holderOf: async ({ boxd, except }, ctx) => {
				for await (const thing of machines.keys(ctx)) {
					if (thing === except) continue;
					const held = await machines.get(thing, ctx);
					if (held?.boxd?.id === boxd && held.phase !== "deleted") return thing as BoxdMachineId;
				}
				return null;
			},
		};
	});
}
