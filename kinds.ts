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
	invalid,
	type MessageData,
	type PiRoamPrincipal,
	type SessionId,
	sleep,
	type Watchable,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import {
	callerKey,
	callerOfPrincipal,
	givesTo,
	makeThing,
	Things,
	thingServer,
} from "@earendil-works/pi-roam/v1/server";
import { machineGone, machineStatus } from "@earendil-works/pi-roam/v1/server/environments";
import { BoxdAccess, checkDraft, works } from "./access.ts";
import {
	BoxdAccount,
	type BoxdAccountId,
	BoxdDraft,
	BoxdMachine,
	type BoxdMachineId,
	BoxdTargets,
	type MachineInput,
	type MadeBy,
	type MadeMachine,
} from "./contract.ts";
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
				agents: () => self.derive([value], ([stored]) => stored.agents),
				setAgents: async (limits, ctx) => {
					await access.setAgents({ thing, limits }, ctx);
					return null;
				},
				agentMachines: async (ctx) => access.agentMachines({ thing }, ctx),
				snapshots: async (ctx) => access.snapshots({ account: thing }, ctx),
				deleteSnapshot: async ({ name }, ctx) => {
					personOf(ctx);
					await access.deleteSnapshot({ account: thing, name }, ctx);
					return null;
				},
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
		implement: ({ thing, workspace, self }) => {
			const access = self.get(BoxdAccess, {});
			const store = self.get(BoxdStore, {});
			const value = store.machines.at(thing);
			/** Makes a machine thing at this machine's place by `by`, once per `key`; it as the maker sees it. */
			const make = async (
				name: string,
				input: MachineInput,
				by: { kind: "person"; person: string } | { kind: "agent"; session: string },
				key: string,
				wait: boolean,
				ctx: Ctx<PiRoamPrincipal>,
			): Promise<MadeMachine> => {
				const place = (value.value.place || workspace) as WorkspaceId;
				const things = await ctx.get(Things, {});
				const { thing: made } = await makeThing(
					things,
					BoxdMachine,
					{ workspace: place, name, input, by: by as Parameters<typeof makeThing>[2]["by"], key },
					ctx,
				);
				// Agents wait for the machine, so their next step can work on it (a create or fork answers in seconds).
				let now = await store.machines.get(made as BoxdMachineId, ctx);
				for (const end = Date.now() + 200_000; wait && now?.phase === "creating" && Date.now() < end; ) {
					await sleep(500, ctx);
					now = await store.machines.get(made as BoxdMachineId, ctx);
				}
				return {
					machine: made,
					name: now?.boxd?.name ?? now?.plannedName ?? "",
					phase: now?.phase ?? "creating",
					problem: now?.problem?.details ?? "",
				};
			};
			/** The session of the agents calling. */
			const sessionOf = (ctx: Ctx<PiRoamPrincipal>): SessionId => {
				const caller = ctx.principal === undefined ? undefined : callerOfPrincipal(ctx.principal);
				if (caller?.kind !== "agent")
					throw forbidden("boxd: agents' tools", { message: messages.message("notAgent") });
				return caller.session;
			};
			return {
				status: machineStatus(self, thing),
				madeBy: () => self.derive([value], ([stored]) => stored.madeBy),
				copiedFrom: () =>
					self.derive([value], ([stored]) =>
						stored.copy === null
							? null
							: {
									kind: stored.copy.kind,
									name: stored.copy.name,
									listening: stored.copy.listening,
									hibernateAfterMinutes: Math.round(stored.copy.hibernateAfter / 60),
									deleteAfterHours: stored.copy.deleteAfterHours ?? null,
									closed: stored.copy.closed,
								},
					),
				snapshot: () => self.derive([value], ([stored]) => stored.snapshot),
				saveSnapshot: async ({ name }, ctx) => {
					await access.saveSnapshot({ thing, name, agents: false }, ctx);
					return null;
				},
				fork: async ({ request, deleteAfterHours, attached }, ctx) => {
					const person = personOf(ctx);
					const stored = value.value;
					if (stored.origin !== "created" && !attached)
						throw invalid("args", "boxd: confirm the fork of an attached machine", {
							message: messages.message("forkAsk") as MessageData,
						});
					return make(
						`${stored.boxd?.name ?? "machine"} fork`,
						{
							kind: "fork",
							account: stored.account as BoxdAccountId,
							source: thing,
							...(deleteAfterHours === undefined ? {} : { deleteAfterHours }),
							...(attached ? { attached: true } : {}),
						},
						{ kind: "person", person },
						`fork ${request}`,
						false,
						ctx,
					);
				},
				agentFork: async ({ request }, ctx) => {
					const session = sessionOf(ctx);
					const stored = value.value;
					return make(
						`${stored.boxd?.name ?? "machine"} fork`,
						{ kind: "fork", account: stored.account as BoxdAccountId, source: thing },
						{ kind: "agent", session },
						`agent ${session} ${request}`,
						true,
						ctx,
					);
				},
				agentCreate: async ({ request, size, hibernateAfterMinutes }, ctx) => {
					const session = sessionOf(ctx);
					const stored = value.value;
					const account = await store.accounts.get(stored.account as BoxdAccountId, ctx);
					return make(
						"agent's machine",
						{
							kind: "create",
							account: stored.account as BoxdAccountId,
							settings: {
								size: size ?? account?.agents.size ?? "2x8",
								hibernateAfterMinutes: hibernateAfterMinutes ?? 30,
							},
						},
						{ kind: "agent", session },
						`agent ${session} ${request}`,
						true,
						ctx,
					);
				},
				agentSnapshot: async ({ name }, ctx) => {
					sessionOf(ctx);
					await access.saveSnapshot({ thing, name, agents: true }, ctx);
					return { name, status: await access.snapshotDone({ thing }, ctx) };
				},
				agentList: async (ctx) => {
					sessionOf(ctx);
					const account = value.value.account as BoxdAccountId;
					const stored = await store.accounts.get(account, ctx);
					const limits = stored?.agents;
					if (limits === undefined || !limits.on)
						return {
							on: false,
							max: 0,
							maxSnapshots: 0,
							size: "",
							deleteAfterHours: null,
							made: [],
							snapshots: [],
						};
					const made = await access.agentMachines({ thing: account }, ctx);
					const snapshots = (await access.snapshots({ account }, ctx)).filter((one) => one.mine);
					return {
						on: true,
						max: limits.max,
						maxSnapshots: limits.maxSnapshots,
						size: limits.size,
						deleteAfterHours: limits.deleteAfterHours,
						made: made.map((one) => ({ machine: one.thing, name: one.name, session: one.session })),
						snapshots: snapshots.map((one) => ({ name: one.name, status: one.status, createdAt: one.createdAt })),
					};
				},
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
		// A person's make needs Edit on the connection. Agents' makes come only from the plugin's own agent methods (the
		// kind's make is people's, so Pi refuses one over the wire): the connection's limits for agents decide them.
		making: async ({ thing, workspace, input, by }, ctx) => {
			const access = await ctx.get(BoxdAccess, {});
			let madeBy: MadeBy;
			if (by.kind === "person") {
				await checkAccount(workspace, input.account, by.person, ctx);
				// A fork copies the machine's memory and disk: only for a person who may change that machine.
				if (input.kind === "fork") await checkMachineEdit(workspace, input.source, by.person, ctx);
				madeBy = { kind: "person" };
			} else if (by.kind === "agent" && input.kind !== "attach") madeBy = { kind: "agent", session: by.session };
			else throw forbidden("boxd: a machine is made by a person", { message: messages.message("noAccount") });
			if (input.kind === "attach")
				await access.attach({ thing, account: input.account, machine: input.machine }, ctx);
			else await access.plan({ thing, place: workspace, input, madeBy }, ctx);
		},
		// After the make committed: the machine is created, forked or made from its snapshot at boxd (Pi retries this
		// until it ends; a retry finds an earlier try's machine by its label and name, so it never makes a second one).
		made: async ({ thing, input }, ctx) => {
			if (input.kind !== "attach") await (await ctx.get(BoxdAccess, {})).create({ thing }, ctx);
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
				snapshots: async (ctx) => {
					if (account === "")
						throw forbidden("boxd: no connection to list", { message: messages.message("noEdit") });
					await check(ctx);
					return access.snapshots({ account }, ctx);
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

/** Refuses a maker without Edit on machine thing `machine` in `workspace`. */
async function checkMachineEdit(workspace: WorkspaceId, machine: string, person: string, ctx: Ctx<PiRoamPrincipal>) {
	const things = await ctx.get(Things, {});
	const answer = await things.answerOf(
		{
			workspace,
			thing: machine as BoxdMachineId,
			callerKey: callerKeyOf({
				kind: "person",
				person: person as Extract<PiRoamPrincipal, { kind: "person" }>["person"],
			}),
		},
		ctx,
	);
	if (answer?.kind !== BoxdMachine.name || !answer.ticks.includes("edit"))
		throw forbidden("boxd: may not fork this machine", { message: messages.message("noEdit") });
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
