// The plugin's store: each boxd connection's and each machine thing's own data, one document per thing keyed by its
// id. Read by key, never listed. It checks no caller: `BoxdAccess` is its one writer. No key ever reaches it, only the
// vault's token for it.

import {
	bool,
	type FacetHost,
	int,
	keyed,
	lit,
	method,
	nul,
	obj,
	opt,
	type PiRoamPrincipal,
	Problem,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { BoxdAccountId, BoxdFacts, BoxdMachineId, CreateSettings, MachinePhase, PreviewBy } from "./contract.ts";
import { machinesPlugin } from "./plugin.ts";

/** A connection as stored: its place, the vault's token for its key, when the key was saved, its last problem. */
const StoredAccount = obj({
	org: str(),
	region: str(),
	token: str(),
	keySavedAt: int(),
	/** Counts changes of the key and place: a client made before one is out of date. */
	revision: int(),
	problem: union([Problem, nul()]),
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
		}),
		nul(),
	]),
});

/** A machine thing's preview as stored (see `StoredPreview`). */
export type StoredPreview = Static<typeof StoredPreview>;

/**
 * Every machine thing's preview, by its thing id (absent: none). Version 2: a preview gained its name, its page title
 * and when it was opened; a version 1 preview (builds before 0.1.0, never released) gets none of them known.
 */
const Previews = machinesPlugin.document("previews", {
	schema: StoredPreview,
	version: 2,
	migrate: (old: unknown): StoredPreview => migratePreview(old),
	keyed: true,
	persist: true,
	initial: (): StoredPreview => ({ preview: null }),
	checkpointWhen: () => true,
});

/** A stored preview of version 1 as version 2 stores it: what it lacks is none known. */
export function migratePreview(old: unknown): StoredPreview {
	const preview = (old as { preview?: Record<string, unknown> | null } | null)?.preview ?? null;
	if (preview === null) return { preview: null };
	return {
		preview: {
			...(preview as Omit<NonNullable<StoredPreview["preview"]>, "name" | "title" | "at">),
			name: typeof preview.name === "string" ? preview.name : "",
			title: typeof preview.title === "string" ? preview.title : "",
			at: typeof preview.at === "number" ? preview.at : 0,
		},
	};
}

/** Every connection's data, by its thing id; absent until made. */
const Accounts = machinesPlugin.document("accounts", {
	schema: StoredAccount,
	version: 1,
	keyed: true,
	persist: true,
	initial: (): StoredAccount => ({ org: "", region: "", token: "", keySavedAt: 0, revision: 0, problem: null }),
	checkpointWhen: () => true,
});

/** Every machine thing's data, by its thing id; absent until made. */
const Machines = machinesPlugin.document("machines", {
	schema: StoredMachine,
	version: 1,
	keyed: true,
	persist: true,
	initial: (): StoredMachine => ({
		account: "",
		origin: "attached",
		boxd: null,
		settings: null,
		phase: "creating",
		problem: null,
	}),
	checkpointWhen: () => true,
});

/** The plugin's data and its writes. */
export const BoxdStore = machinesPlugin.local("store", {
	// 2: previews.
	version: 2,
	params: {},
	members: {
		accounts: keyed(StoredAccount),
		machines: keyed(StoredMachine),
		previews: keyed(StoredPreview),
		/** Sets or clears (`null`) a machine thing's preview. */
		setPreview: method(obj({ thing: BoxdMachineId, preview: StoredPreview })),
		setAccount: method(obj({ thing: BoxdAccountId, account: StoredAccount })),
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
