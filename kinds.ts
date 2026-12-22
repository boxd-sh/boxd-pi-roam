// The two kinds on the server (`thingServer`), the person's draft (`BoxdDraft`) and the workers' targets
// (`BoxdTargets`). Every write goes through `BoxdAccess`. A make of a machine is checked as its maker's: they need Edit
// on the connection there.

import {
	type Admission,
	type AdmitSelf,
	allow,
	type Ctx,
	callerKeyOf,
	constant,
	deny,
	type FacetHost,
	forbidden,
	type PiRoamPrincipal,
	type Watchable,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { callerKey, callerOfPrincipal, givesTo, Things, thingServer } from "@earendil-works/pi-roam/v1/server";
import { machineGone, machineStatus } from "@earendil-works/pi-roam/v1/server/environments";
import { BoxdAccess, checkDraft, works } from "./access.ts";
import { BoxdAccount, type BoxdAccountId, BoxdDraft, BoxdMachine, BoxdTargets } from "./contract.ts";
import { messages } from "./messages.ts";
import { BoxdStore } from "./store.ts";

/** Serves the kinds, the draft and the targets on `host`. */
export function serveKinds(host: FacetHost<PiRoamPrincipal>): void {
	thingServer(host, BoxdAccount, {
		implement: ({ thing, self }) => {
			const access = self.get(BoxdAccess, {});
			const value = self.get(BoxdStore, {}).accounts.at(thing);
			return {
				org: () => self.derive([value], ([stored]) => stored.org),
				region: () => self.derive([value], ([stored]) => stored.region),
				keySavedAt: () => self.derive([value], ([stored]) => stored.keySavedAt),
				problem: () => self.derive([value], ([stored]) => stored.problem),
				// Edit is people's: the caller is a person.
				setKey: async ({ key }, ctx) => {
					await access.setKey({ thing, key, person: personOf(ctx) }, ctx);
					return null;
				},
				setPlace: async ({ org, region }, ctx) => {
					await access.setPlace({ thing, org, region }, ctx);
					return null;
				},
				test: async (ctx) => {
					const stored = value.value;
					return access.test({ account: thing, org: stored.org, region: stored.region }, ctx);
				},
			};
		},
		making: async ({ thing, input, by }, ctx) => {
			// A key comes only from a person's draft: server code has none to hand over.
			if (by.kind !== "person")
				throw forbidden("boxd: a connection is made by a person", { message: messages.message("noMake") });
			await (await ctx.get(BoxdAccess, {})).makeAccount({ thing, input, person: by.person }, ctx);
		},
		deleted: async (thing, ctx) => {
			await (await ctx.get(BoxdAccess, {})).forgetAccount({ thing }, ctx);
		},
	});
	thingServer(host, BoxdMachine, {
		// Device policy may restrict machines (by the kind's entry or the machines' interface).
		policy: { restrict: {} },
		implement: ({ thing, self }) => {
			const access = self.get(BoxdAccess, {});
			const value = self.get(BoxdStore, {}).machines.at(thing);
			return {
				status: machineStatus(self, thing),
				account: () => self.derive([value], ([stored]) => stored.account),
				origin: () => self.derive([value], ([stored]) => (stored.origin === "created" ? "created" : "attached")),
				boxd: () => self.derive([value], ([stored]) => stored.boxd),
				settings: () => self.derive([value], ([stored]) => stored.settings),
				phase: () => self.derive([value], ([stored]) => stored.phase),
				problem: () => self.derive([value], ([stored]) => stored.problem),
				refresh: async (ctx) => {
					await access.refresh({ thing }, ctx);
					return null;
				},
				hibernate: async (ctx) => {
					await access.hibernate({ thing }, ctx);
					return null;
				},
				retryCreate: async (ctx) => {
					await access.retryCreate({ thing }, ctx);
					return null;
				},
				deleteOnBoxd: async ({ name }, ctx) => {
					await access.deleteOnBoxd({ thing, name }, ctx);
					return null;
				},
			};
		},
		making: async ({ thing, workspace, input, by }, ctx) => {
			if (by.kind !== "person")
				throw forbidden("boxd: a machine is made by a person", { message: messages.message("noAccount") });
			await checkAccount(workspace, input.account, by.person, ctx);
			const access = await ctx.get(BoxdAccess, {});
			if (input.kind === "attach")
				await access.attach({ thing, account: input.account, machine: input.machine }, ctx);
			else await access.planCreate({ thing, account: input.account, settings: input.settings }, ctx);
		},
		// After the make committed: the machine is created at boxd (Pi retries this until it ends; a retry finds an
		// earlier try's machine by its label, so it never makes a second one).
		made: async ({ thing, input }, ctx) => {
			if (input.kind === "create") await (await ctx.get(BoxdAccess, {})).create({ thing }, ctx);
		},
		// Removing the thing from Pi: its connections close; the machine at boxd stays (Delete on boxd deletes it).
		deleted: async (thing, ctx) => {
			await machineGone(thing, ctx);
			await (await ctx.get(BoxdAccess, {})).forgetMachine({ thing }, ctx);
		},
	});
	host.serve(
		BoxdDraft,
		({ workspace, account }, principal, _admitted, self) => {
			// Admitted only for a person (`admitDrafter`).
			const { person } = principal as Extract<PiRoamPrincipal, { kind: "person" }>;
			const access = self.get(BoxdAccess, {});
			const check = async (ctx: Ctx<PiRoamPrincipal>) => {
				const things = await ctx.get(Things, {});
				const answer = await things.answerOf(
					{ workspace, thing: account === "" ? workspace : account, callerKey: callerKey(principal) },
					ctx,
				);
				checkDraft(answer ?? undefined, account);
			};
			return {
				stageKey: async ({ key }, ctx) => {
					await check(ctx);
					return access.stageKey({ person, draft: { workspace, account }, key }, ctx);
				},
				test: async ({ key, org, region }, ctx) => {
					await check(ctx);
					return access.test(
						{
							...(account === "" ? {} : { account }),
							...(key === undefined ? {} : { key }),
							person,
							org,
							region,
						},
						ctx,
					);
				},
				machines: async (ctx) => {
					if (account === "")
						throw forbidden("boxd: no connection to list", { message: messages.message("noEdit") });
					await check(ctx);
					return access.machines({ account }, ctx);
				},
			};
		},
		{ admit: admitDrafter },
	);
	host.serve(
		BoxdTargets,
		({ workspace, machine }, principal, _admitted, self) => {
			const access = self.get(BoxdAccess, {});
			// Admitted only for a session's agent (`admitWorking`): the principal is a worker's.
			const session = principal.kind === "worker" ? principal.session : undefined;
			return {
				target: async (ctx) => {
					if (session === undefined) throw new Error("boxd: no session's agent");
					return access.target({ machine, holder: { kind: "agent", workspace, session } }, ctx);
				},
			};
		},
		{ admit: admitWorking },
	);
}

/** The person a people's method is called by. */
function personOf(ctx: Ctx<PiRoamPrincipal>) {
	const principal = ctx.principal;
	if (principal?.kind !== "person")
		throw forbidden("boxd: a person's change", { message: messages.message("noEdit") });
	return principal.person;
}

/** Refuses a maker without Edit on connection `account` in `workspace`. */
async function checkAccount(workspace: WorkspaceId, account: string, person: string, ctx: Ctx<PiRoamPrincipal>) {
	const things = await ctx.get(Things, {});
	const answer = await things.answerOf(
		{
			workspace,
			thing: account as BoxdAccountId,
			callerKey: callerKeyOf({
				kind: "person",
				person: person as Extract<PiRoamPrincipal, { kind: "person" }>["person"],
			}),
		},
		ctx,
	);
	if (answer?.kind !== BoxdAccount.name || !answer.ticks.includes("edit"))
		throw forbidden("boxd: may not use this connection here", { message: messages.message("noAccount") });
}

const DRAFTER: Admission<Record<never, never>> = allow({});
const NOT_A_DRAFTER = deny("boxd: may not add connections here", messages.message("noMake"));
const NOT_AN_EDITOR = deny("boxd: may not change this connection", messages.message("noEdit"));

/**
 * `BoxdDraft`'s admission, live: for a make (`account` `""`), a person whose answer on `workspace` offers connections
 * to make; else one who holds Edit on connection `account` there.
 */
function admitDrafter(
	{ workspace, account }: { readonly workspace: WorkspaceId; readonly account: string },
	principal: PiRoamPrincipal,
	self: AdmitSelf,
): Watchable<Admission<object>> {
	const caller = callerOfPrincipal(principal);
	if (caller.kind !== "person") return constant(NOT_A_DRAFTER);
	const answers = givesTo(self, workspace, caller);
	return self.derive([answers], ([answers]) => {
		if (account === "") {
			const makes = Object.hasOwn(answers, workspace) ? answers[workspace]?.makes : undefined;
			return makes?.includes(BoxdAccount.name) === true ? DRAFTER : NOT_A_DRAFTER;
		}
		const answer = Object.hasOwn(answers, account) ? answers[account] : undefined;
		return answer?.kind === BoxdAccount.name && answer.ticks.includes("edit") ? DRAFTER : NOT_AN_EDITOR;
	});
}

const NOT_WORKING: Admission<never> = deny(
	"boxd: not an agent working on this machine here",
	messages.message("notAgent"),
);
const WORKING: Admission<Record<string, never>> = allow({});

/** `BoxdTargets`' admission: an agent whose answer on `machine` in `workspace` is a boxd machine's with Work, live. */
function admitWorking(
	{ workspace, machine }: { readonly workspace: WorkspaceId; readonly machine: string },
	principal: PiRoamPrincipal,
	self: AdmitSelf,
): Watchable<Admission<Record<string, never>>> {
	const caller = callerOfPrincipal(principal);
	if (caller.kind !== "agent") return constant(NOT_WORKING);
	const answers = givesTo(self, workspace, caller);
	return self.derive([answers], ([answers]) => (works(answers, machine, caller) ? WORKING : NOT_WORKING));
}
