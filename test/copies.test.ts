// Forks, snapshots and machines agents make, on Pi Roam's kind server with a fake boxd (`fake-boxd.ts`):
// - a fork is a new machine thing at the source's place, created by Pi (so Delete at boxd works on it, and only on
//   it), isolated, with its own name and labels set over the ones it inherits, the source's hibernate time and the
//   delete-after asked for; a sleeping source is never woken; a request made twice, or a lost answer, makes one fork;
//   its address goes back to the port boxd finds, and what listens in it is told; an attached source needs the person's yes;
// - a snapshot is saved from a woken machine and followed until ready; its name never overwrites one there; only one
//   this Pi saved can be deleted, by a person with Delete snapshots; a machine is made from one;
// - agents make nothing until a person switches it on; then within the maximum (ten at once can't pass it), the size
//   limit and the delete-after; their machines say which session made them; they can't fork an attached machine.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { ChordError } from "@earendil-works/pi-roam/v1";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	until,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ids, type PagePerson, within } from "@earendil-works/pi-roam/v1/testing";
import { forkSettled } from "../access.ts";
import { BoxdProblem } from "../boxd-api.ts";
import {
	AGENT_LIMITS_DEFAULT,
	BoxdAccount,
	type BoxdAccountId,
	BoxdDraft,
	BoxdMachine,
	type BoxdMachineId,
	type MachineInput,
} from "../contract.ts";
import { BoxdStore } from "../store.ts";
import { FakeBoxd } from "./fake-boxd.ts";
import { type KindWorld, kindWorld } from "./kind-world.ts";

const KEY = "test-key-0123456789abcdef";

let k: KindWorld["k"];
let boxd: FakeBoxd;
let ann: PagePerson;
let world: KindWorld;

beforeEach(async () => {
	boxd = new FakeBoxd();
	world = await kindWorld(boxd);
	({ k, ann } = world);
});
afterEach(() => world.close());

function as<T>(who: PiRoamPrincipal, fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
	return k.host.root(fn, context, { principal: who });
}

async function account(where: WorkspaceId = k.pi): Promise<BoxdAccountId> {
	const key = await as(ann, async (ctx) =>
		(await ctx.get(BoxdDraft, { workspace: where, account: "" })).stageKey({ key: KEY }, ctx),
	);
	return (await k.things.make(
		{
			kind: BoxdAccount.name,
			name: "boxd",
			workspace: where,
			input: { key, org: "acme", region: "nyc" },
			by: { kind: "person", person: ann.person },
		},
		context,
	)) as BoxdAccountId;
}

async function machine(input: MachineInput, where: WorkspaceId = k.pi): Promise<BoxdMachineId> {
	return (await k.things.make(
		{ kind: BoxdMachine.name, name: "box", workspace: where, input, by: { kind: "person", person: ann.person } },
		context,
	)) as BoxdMachineId;
}

function holding<T>(
	who: PiRoamPrincipal,
	thing: BoxdMachineId,
	fn: (r: MachineRef, ctx: Ctx<PiRoamPrincipal>) => Promise<T>,
	where: WorkspaceId = k.pi,
): Promise<T> {
	return as(who, async (ctx) => fn(await ref(ctx, where, thing), ctx));
}
/** Asserts that `promise` is refused with the plugin's message `key`. */
async function refused(promise: Promise<unknown>, _code: undefined, key: string): Promise<void> {
	await assert.rejects(promise, (error: ChordError) => {
		assert.equal((error.details as { message?: { key?: string } } | undefined)?.message?.key, key, error.message);
		return true;
	});
}

function ref(ctx: Ctx<PiRoamPrincipal>, workspace: WorkspaceId, thing: BoxdMachineId) {
	return ctx.get(BoxdMachine.contract, { workspace, thing });
}
function accountRef(ctx: Ctx<PiRoamPrincipal>, workspace: WorkspaceId, thing: BoxdAccountId) {
	return ctx.get(BoxdAccount.contract, { workspace, thing });
}

type MachineRef = Awaited<ReturnType<typeof ref>>;

function phaseIs(thing: BoxdMachineId, phase: string, where: WorkspaceId = k.pi) {
	return holding(ann, thing, (r, ctx) => until(r.phase!, (now) => now === phase, within(phase, ctx)), where);
}

/** A machine Pi created, ready. */
async function created(acc: BoxdAccountId, where: WorkspaceId = k.pi): Promise<BoxdMachineId> {
	const box = await machine(
		{ kind: "create", account: acc, settings: { size: "2x8", hibernateAfterMinutes: 30 } },
		where,
	);
	await phaseIs(box, "ready", where);
	return box;
}

/** The boxd machine of thing `thing`, as Ann sees it. */
function boxdOf(thing: BoxdMachineId, where: WorkspaceId = k.pi) {
	return holding(ann, thing, async (r) => r.boxd!.value, where);
}

describe("a fork", () => {
	it("is a new machine Pi created: isolated, its own name and labels, the source's hibernate time, never woken", async () => {
		const acc = await account();
		const source = await created(acc);
		const src = (await boxdOf(source))!;
		boxd.machines.set(src.id, { ...boxd.machines.get(src.id)!, status: "hibernated" });
		const made = await holding(ann, source, (r, ctx) => r.fork!({ request: "request-1", attached: false }, ctx));
		await phaseIs(made.machine as BoxdMachineId, "ready");
		assert.equal(boxd.count("fork"), 1);
		assert.equal(boxd.count("wake"), 0, "the sleeping source stays asleep");
		assert.equal(boxd.machines.get(src.id)!.status, "hibernated");
		const fork = (await boxdOf(made.machine as BoxdMachineId))!;
		const atBoxd = boxd.machines.get(fork.id)!;
		assert.notEqual(fork.name, src.name);
		assert.match(fork.name, /^t-[0-9a-f]{10}$/);
		assert.equal(atBoxd.labels["pi-roam-thing"], made.machine, "its own thing label over the source's");
		assert.equal(atBoxd.labels["pi-roam-agent"], "none");
		assert.equal(atBoxd.isolated, true);
		assert.equal(atBoxd.hibernateAfter, 1800, "the source's hibernate time");
		assert.equal(boxd.forks[0]!.params.deleteAfter, 0, "no delete-after asked: none, not the source's timer");
		await holding(ann, made.machine as BoxdMachineId, async (r) => {
			assert.equal(r.origin!.value, "created");
			assert.deepEqual(r.madeBy!.value, { kind: "person" });
			assert.equal(r.copiedFrom!.value?.kind, "fork");
			assert.equal(r.copiedFrom!.value?.name, src.name);
		});
	});

	it("takes the delete-after asked for", async () => {
		const acc = await account();
		const source = await created(acc);
		const made = await holding(ann, source, (r, ctx) =>
			r.fork!({ request: "request-2", attached: false, deleteAfterHours: 5 }, ctx),
		);
		await phaseIs(made.machine as BoxdMachineId, "ready");
		assert.equal(boxd.forks[0]!.params.deleteAfter, 5 * 3600);
	});

	it("is made once for a request sent twice, and once when boxd's answer was lost", async () => {
		const acc = await account();
		const source = await created(acc);
		const fork = boxd.fork.bind(boxd);
		boxd.fork = async (id, params) => {
			await fork(id, params);
			throw new BoxdProblem("timedOut", "no answer");
		};
		const [a, b] = await holding(ann, source, (r, ctx) =>
			Promise.all([
				r.fork!({ request: "request-3", attached: false }, ctx),
				r.fork!({ request: "request-3", attached: false }, ctx),
			]),
		);
		assert.equal(a.machine, b.machine, "one thing");
		await phaseIs(a.machine as BoxdMachineId, "ready");
		assert.equal(boxd.forks.length, 1, "one fork at boxd");
		assert.equal(boxd.machines.size, 2);
	});

	it("puts its address back to the port boxd finds, and says what still listens in it", async () => {
		const acc = await account();
		const source = await created(acc);
		boxd.onExec = (_id, command) =>
			command.startsWith("ss ")
				? {
						exitCode: 0,
						stdout:
							"LISTEN 0 511 0.0.0.0:5173 0.0.0.0:*\nLISTEN 0 5 127.0.0.1:9000 0.0.0.0:*\nLISTEN 0 4096 *:14500 *:*\n",
						stderr: "",
					}
				: { exitCode: 0, stdout: "", stderr: "" };
		// The fork inherits the source's address setting: pinned to the previewed port.
		const fork = boxd.fork.bind(boxd);
		boxd.fork = async (id, params) => {
			const made = await fork(id, params);
			boxd.routes.set(made.id, { domain: `${made.name}.nyc.boxd.sh`, port: 5173, auto: false, signIn: false });
			return made;
		};
		const made = await holding(ann, source, (r, ctx) => r.fork!({ request: "request-4", attached: false }, ctx));
		await phaseIs(made.machine as BoxdMachineId, "ready");
		const id = (await boxdOf(made.machine as BoxdMachineId))!.id;
		assert.equal(boxd.routes.get(id)?.auto, true, "no longer pinned to the source's preview");
		await holding(ann, made.machine as BoxdMachineId, async (r) =>
			assert.deepEqual(r.copiedFrom!.value?.listening, [
				{ port: 5173, loopback: false },
				{ port: 9000, loopback: true },
			]),
		);
	});

	it("of an attached machine needs the person's yes", async () => {
		const acc = await account();
		const mine = boxd.add({ id: "mine", name: "mine", isolated: false });
		const attached = await machine({ kind: "attach", account: acc, machine: mine.id });
		await holding(ann, attached, async (r, ctx) => {
			await refused(r.fork!({ request: "request-5", attached: false }, ctx), undefined, "forkAsk");
			const made = await r.fork!({ request: "request-6", attached: true }, ctx);
			await until(
				(await ref(ctx, k.pi, made.machine as BoxdMachineId)).phase!,
				(now) => now === "ready",
				within("ready", ctx),
			);
		});
		assert.equal(boxd.forks.length, 1);
	});

	it("is deleted at boxd through its own thing only", async () => {
		const acc = await account();
		const source = await created(acc);
		const src = (await boxdOf(source))!;
		const made = await holding(ann, source, (r, ctx) => r.fork!({ request: "request-7", attached: false }, ctx));
		await phaseIs(made.machine as BoxdMachineId, "ready");
		const fork = (await boxdOf(made.machine as BoxdMachineId))!;
		await holding(ann, made.machine as BoxdMachineId, (r, ctx) => r.deleteOnBoxd!({ name: fork.name }, ctx));
		assert.equal(boxd.machines.has(fork.id), false);
		assert.equal(boxd.machines.has(src.id), true, "the source stays");
	});
});

describe("snapshots", () => {
	it("are saved from a woken machine and followed until ready", async () => {
		const acc = await account();
		const box = await created(acc);
		const id = (await boxdOf(box))!.id;
		boxd.machines.set(id, { ...boxd.machines.get(id)!, status: "hibernated" });
		await holding(ann, box, async (r, ctx) => {
			await r.saveSnapshot!({ name: "snap-1" }, ctx);
			assert.equal(r.snapshot!.value?.status ?? "saving", "saving");
			await until(r.snapshot!, (now) => now?.status === "ready", within("ready", ctx));
		});
		assert.equal(boxd.count("wake"), 1);
		await holding(ann, box, (r, ctx) =>
			refused(r.saveSnapshot!({ name: "snap-1" }, ctx), undefined, "snapshotTaken"),
		);
	});

	it("make a machine, isolated and labelled for its own thing", async () => {
		const acc = await account();
		const box = await created(acc);
		await holding(ann, box, async (r, ctx) => {
			await r.saveSnapshot!({ name: "snap-2" }, ctx);
			await until(r.snapshot!, (now) => now?.status === "ready", within("ready", ctx));
		});
		const from = await machine({ kind: "snapshot", account: acc, snapshot: "snap-2", hibernateAfterMinutes: 10 });
		await phaseIs(from, "ready");
		const made = boxd.machines.get((await boxdOf(from))!.id)!;
		assert.equal(made.labels["pi-roam-thing"], from);
		assert.equal(made.hibernateAfter, 600);
		assert.equal(boxd.restores[0]!.snapshot, "snap-2");
		await holding(ann, from, async (r) => assert.equal(r.copiedFrom!.value?.kind, "snapshot"));
	});

	it("are deleted only when this Pi saved them, by a person with Delete snapshots", async () => {
		const acc = await account();
		const box = await created(acc);
		await holding(ann, box, async (r, ctx) => {
			await r.saveSnapshot!({ name: "ours" }, ctx);
			await until(r.snapshot!, (now) => now?.status === "ready", within("ready", ctx));
		});
		boxd.snapshotsByName.set("theirs", {
			id: "snap-theirs",
			name: "theirs",
			status: "ready",
			sizeBytes: 5,
			createdAt: 1,
			storage: "local",
			labels: {},
		});
		const bob = await k.person("Bob");
		await as(bob, async (ctx) => {
			const r = await accountRef(ctx, k.pi, acc);
			assert.equal(r.deleteSnapshot, undefined, "an Editor has no Delete snapshots");
		});
		await as(ann, async (ctx) => {
			const r = await accountRef(ctx, k.pi, acc);
			const listed = await r.snapshots!(ctx);
			assert.deepEqual(
				listed.map((one) => [one.name, one.mine]),
				[
					["ours", true],
					["theirs", false],
				],
			);
			await refused(r.deleteSnapshot!({ name: "theirs" }, ctx), undefined, "notOurSnapshot");
			await r.deleteSnapshot!({ name: "ours" }, ctx);
		});
		assert.deepEqual([...boxd.snapshotsByName.keys()], ["theirs"]);
	});
});

describe("machines agents make", () => {
	const session = ids.session("s1");
	const agents: PiRoamPrincipal = { kind: "worker", session } as PiRoamPrincipal;

	/** A place where session s1's agents are Editors, with a connection and a machine Pi created there. */
	async function place(limits = AGENT_LIMITS_DEFAULT) {
		const where = await k.workspace(session);
		const acc = await account(where);
		await as(ann, async (ctx) => (await accountRef(ctx, where, acc)).setAgents!(limits, ctx));
		const box = await created(acc, where);
		return { where, acc, box };
	}

	it("are refused until a person switches it on, with what to do", async () => {
		const { where, box } = await place();
		await holding(
			agents,
			box,
			(r, ctx) => refused(r.agentCreate!({ request: "agent-request-1" }, ctx), undefined, "agentsOff"),
			where,
		);
		assert.equal(boxd.count("create"), 1, "only the person's machine");
	});

	it("are held to the maximum when ten ask at once, and say which session made them", async () => {
		const { where, acc, box } = await place({ ...AGENT_LIMITS_DEFAULT, on: true });
		const results = await holding(
			agents,
			box,
			(r, ctx) =>
				Promise.allSettled(
					Array.from({ length: 10 }, (_, n) => r.agentCreate!({ request: `agent-request-${n}` }, ctx)),
				),
			where,
		);
		const made = results.filter((one) => one.status === "fulfilled");
		assert.equal(made.length, 3);
		assert.equal(boxd.count("create"), 1 + 3);
		for (const one of results.filter((r) => r.status === "rejected")) {
			assert.equal((one.reason as { details?: { message?: { key?: string } } }).details?.message?.key, "agentsFull");
			// What the agent reads says what to do.
			assert.match(
				(one.reason as Error).message,
				/Work on one of them .* or ask a person to delete one or raise the maximum/,
			);
		}
		const first = (made[0] as PromiseFulfilledResult<{ machine: string }>).value.machine as BoxdMachineId;
		await holding(ann, first, async (r) => assert.deepEqual(r.madeBy!.value, { kind: "agent", session }), where);
		const atBoxd = boxd.machines.get((await boxdOf(first, where))!.id)!;
		assert.equal(atBoxd.labels["pi-roam-agent"], acc);
		assert.equal(boxd.machines.get((await boxdOf(first, where))!.id)!.hibernateAfter, 1800, "always hibernates");
		// A fork counts too: the fourth is refused.
		await holding(
			agents,
			box,
			(r, ctx) => refused(r.agentFork!({ request: "agent-fork" }, ctx), undefined, "agentsFull"),
			where,
		);
		// One deleted at boxd no longer counts.
		boxd.machines.delete((await boxdOf(first, where))!.id);
		const fork = await holding(agents, box, (r, ctx) => r.agentFork!({ request: "agent-fork-2" }, ctx), where);
		assert.equal(fork.phase, "ready");
	});

	it("count from what is stored and what boxd has, not from memory", async () => {
		const { where, acc, box } = await place({ ...AGENT_LIMITS_DEFAULT, on: true, max: 2 });
		// Machines at boxd labelled as agents' machines of this connection (the ledger lost them): they count.
		boxd.add({ id: "lost-1", labels: { "pi-roam-agent": acc } });
		boxd.add({ id: "lost-2", labels: { "pi-roam-agent": acc } });
		await holding(
			agents,
			box,
			(r, ctx) => refused(r.agentCreate!({ request: "agent-request-x" }, ctx), undefined, "agentsFull"),
			where,
		);
	});

	it("keep to the size limit and the connection's delete-after", async () => {
		const { where, box } = await place({ on: true, max: 3, size: "2x8", deleteAfterHours: 6, maxSnapshots: 3 });
		await holding(
			agents,
			box,
			(r, ctx) => refused(r.agentCreate!({ request: "agent-big", size: "4x16" }, ctx), undefined, "agentsTooBig"),
			where,
		);
		const made = await holding(
			agents,
			box,
			(r, ctx) => r.agentCreate!({ request: "agent-small", size: "1x4" }, ctx),
			where,
		);
		assert.equal(made.phase, "ready");
		await holding(
			ann,
			made.machine as BoxdMachineId,
			async (r) => assert.equal(r.settings!.value?.deleteAfterHours, 6),
			where,
		);
	});

	it("can't fork or snapshot an attached machine", async () => {
		const where = await k.workspace(session);
		const acc = await account(where);
		await as(ann, async (ctx) =>
			(await accountRef(ctx, where, acc)).setAgents!({ ...AGENT_LIMITS_DEFAULT, on: true }, ctx),
		);
		boxd.add({ id: "theirs", name: "theirs" });
		const attached = await machine({ kind: "attach", account: acc, machine: "theirs" }, where);
		await holding(
			agents,
			attached,
			async (r, ctx) => {
				await refused(r.agentFork!({ request: "agent-fork-a" }, ctx), undefined, "agentsAttached");
				await refused(r.agentSnapshot!({ name: "agent-snap" }, ctx), undefined, "agentsAttached");
			},
			where,
		);
	});

	it("have no delete: agents get no Delete at boxd", async () => {
		const { where, box } = await place({ ...AGENT_LIMITS_DEFAULT, on: true });
		await holding(agents, box, async (r) => assert.equal(r.deleteOnBoxd, undefined), where);
	});
});

describe("a fork while its source goes to sleep", () => {
	it("waits until the source sleeps, never waking it, and forks then", async () => {
		const source = boxd.add({ id: "src", status: "suspended" });
		let refusals = 0;
		const fork = boxd.fork.bind(boxd);
		boxd.fork = async (id, params) => {
			if (boxd.machines.get(id)?.status !== "hibernated") {
				refusals++;
				// As boxd answers it, then the hibernate ends.
				setTimeout(() => boxd.machines.set(id, { ...boxd.machines.get(id)!, status: "hibernated" }), 30);
				throw new BoxdProblem(
					"conflict",
					"cannot fork source: a hibernate is queued or in progress on this machine",
				);
			}
			return fork(id, params);
		};
		const made = await forkSettled(boxd, source.id, { name: "f", labels: {}, deleteAfter: 0 }, 5_000, 10);
		assert.equal(refusals, 1);
		assert.equal(made.name, "f");
		assert.equal(boxd.count("wake"), 0);
	});
});

describe("the review's cases", () => {
	const session = ids.session("s2");
	const agents: PiRoamPrincipal = { kind: "worker", session } as PiRoamPrincipal;

	it("refuses agents a fork larger than the connection's size", async () => {
		const where = await k.workspace(session);
		const acc = await account(where);
		await as(ann, async (ctx) =>
			(await accountRef(ctx, where, acc)).setAgents!({ ...AGENT_LIMITS_DEFAULT, on: true, size: "1x4" }, ctx),
		);
		const box = await created(acc, where);
		await holding(
			agents,
			box,
			(r, ctx) => refused(r.agentFork!({ request: "agent-fork-big" }, ctx), undefined, "agentsTooBig"),
			where,
		);
		assert.equal(boxd.count("fork"), 0);
	});

	it("refuses a person's plain make of a fork without Edit on the machine, or of an attached one not asked", async () => {
		const acc = await account();
		const box = await created(acc);
		const bob = await k.person("Bob");
		await k.role(k.pi, box, { kind: "person", person: bob.person }, "viewer");
		await assert.rejects(
			k.things.make(
				{
					kind: BoxdMachine.name,
					name: "copy",
					workspace: k.pi,
					input: { kind: "fork", account: acc, source: box },
					by: { kind: "person", person: bob.person },
				},
				context,
			),
		);
		boxd.add({ id: "theirs", name: "theirs", isolated: false });
		const attached = await machine({ kind: "attach", account: acc, machine: "theirs" });
		await assert.rejects(machine({ kind: "fork", account: acc, source: attached }));
		assert.equal(boxd.count("fork"), 0);
	});

	it("keeps a switch-off made while an agents' make waits on boxd", async () => {
		const where = await k.workspace(session);
		const acc = await account(where);
		await as(ann, async (ctx) =>
			(await accountRef(ctx, where, acc)).setAgents!({ ...AGENT_LIMITS_DEFAULT, on: true }, ctx),
		);
		const box = await created(acc, where);
		const gate = Promise.withResolvers<void>();
		const entered = Promise.withResolvers<void>();
		const list = boxd.list.bind(boxd);
		boxd.list = async (labels) => {
			if (labels?.["pi-roam-agent"] !== undefined) {
				entered.resolve();
				await gate.promise;
			}
			return list(labels);
		};
		const making = holding(agents, box, (r, ctx) => r.agentCreate!({ request: "agent-slow" }, ctx), where);
		making.catch(() => undefined);
		await entered.promise;
		await as(ann, async (ctx) =>
			(await accountRef(ctx, where, acc)).setAgents!({ ...AGENT_LIMITS_DEFAULT, on: false }, ctx),
		);
		gate.resolve();
		await refused(making, undefined, "agentsOff");
		await as(ann, async (ctx) => assert.equal((await accountRef(ctx, where, acc)).agents!.value.on, false));
	});

	it("follows a snapshot again after a restart, so it never stays saving", async () => {
		const acc = await account();
		const box = await created(acc);
		boxd.snapshotReadsPending = 1_000_000;
		await holding(ann, box, (r, ctx) => r.saveSnapshot!({ name: "across" }, ctx));
		await k.reload();
		const saved = boxd.snapshotsByName.get("across")!;
		boxd.snapshotsByName.set("across", { ...saved, status: "ready" });
		await holding(ann, box, (r, ctx) =>
			until(r.snapshot!, (now) => now?.status === "ready", within("ready after a restart", ctx)),
		);
	});
});

describe("the second list's cases", () => {
	const session = ids.session("s3");
	const agents: PiRoamPrincipal = { kind: "worker", session } as PiRoamPrincipal;

	async function placeOn(limits: Partial<typeof AGENT_LIMITS_DEFAULT>) {
		const where = await k.workspace(session);
		const acc = await account(where);
		await as(ann, async (ctx) =>
			(await accountRef(ctx, where, acc)).setAgents!({ ...AGENT_LIMITS_DEFAULT, on: true, ...limits }, ctx),
		);
		const box = await created(acc, where);
		return { where, acc, box };
	}

	it("holds an agents' make that is still being created, however long it takes", async () => {
		const { where, acc, box } = await placeOn({ max: 1 });
		const gate = Promise.withResolvers<void>();
		const create = boxd.create.bind(boxd);
		boxd.create = async (params) => {
			if (params.labels["pi-roam-agent"] === acc) await gate.promise;
			return create(params);
		};
		const first = holding(agents, box, (r, ctx) => r.agentCreate!({ request: "agent-slow-1" }, ctx), where);
		first.catch(() => undefined);
		// The reservation is an hour old by now: it still holds while its machine is being created.
		await as(ann, async (ctx) => {
			const store = await ctx.get(BoxdStore, {});
			for (let i = 0; i < 100 && ((await store.accounts.get(acc, ctx))?.agentMade.length ?? 0) === 0; i++)
				await new Promise((r) => setTimeout(r, 20));
			const now = (await store.accounts.get(acc, ctx))!;
			await store.setAgentMade(
				{ thing: acc, agentMade: now.agentMade.map((entry) => ({ ...entry, at: Date.now() - 3_600_000 })) },
				ctx,
			);
		});
		await holding(
			agents,
			box,
			(r, ctx) => refused(r.agentCreate!({ request: "agent-slow-2" }, ctx), undefined, "agentsFull"),
			where,
		);
		gate.resolve();
		await first;
	});

	it("holds agents to their maximum of snapshots", async () => {
		const { where, box } = await placeOn({ maxSnapshots: 1 });
		await holding(
			agents,
			box,
			async (r, ctx) => {
				assert.equal((await r.agentSnapshot!({ name: "agent-snap-a" }, ctx)).status, "ready");
				await refused(r.agentSnapshot!({ name: "agent-snap-b" }, ctx), undefined, "agentsSnapshotsFull");
			},
			where,
		);
		// A person's snapshot doesn't count against agents.
		await holding(ann, box, (r, ctx) => r.saveSnapshot!({ name: "person-snap" }, ctx), where);
	});

	it("keeps a snapshot whose save answer was lost as its own, so it can be deleted", async () => {
		const acc = await account();
		const box = await created(acc);
		const save = boxd.saveSnapshot.bind(boxd);
		boxd.saveSnapshot = async (id, name) => {
			await save(id, name);
			throw new BoxdProblem("timedOut", "no answer");
		};
		await holding(ann, box, async (r, ctx) => {
			await r.saveSnapshot!({ name: "lost" }, ctx);
			await until(r.snapshot!, (now) => now?.status === "ready", within("ready", ctx));
		});
		await as(ann, async (ctx) => {
			const r = await accountRef(ctx, k.pi, acc);
			assert.deepEqual(
				(await r.snapshots!(ctx)).map((one) => [one.name, one.mine]),
				[["lost", true]],
			);
			await r.deleteSnapshot!({ name: "lost" }, ctx);
		});
		assert.equal(boxd.snapshotsByName.size, 0);
	});

	it("lets one of two saves of one name at once through", async () => {
		const acc = await account();
		const one = await created(acc);
		const two = await created(acc);
		const results = await Promise.allSettled([
			holding(ann, one, (r, ctx) => r.saveSnapshot!({ name: "same" }, ctx)),
			holding(ann, two, (r, ctx) => r.saveSnapshot!({ name: "same" }, ctx)),
		]);
		assert.deepEqual(results.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
		assert.equal(boxd.count("saveSnapshot"), 1);
	});

	it("gives a machine from a snapshot no delete-after unless asked, explicitly", async () => {
		const acc = await account();
		const box = await created(acc);
		await holding(ann, box, async (r, ctx) => {
			await r.saveSnapshot!({ name: "base" }, ctx);
			await until(r.snapshot!, (now) => now?.status === "ready", within("ready", ctx));
		});
		const from = await machine({ kind: "snapshot", account: acc, snapshot: "base", hibernateAfterMinutes: 10 });
		await phaseIs(from, "ready");
		assert.equal(boxd.restores[0]!.deleteAfter, 0);
	});
});

describe("a copy of a machine with a private preview", () => {
	/** A source whose address points at the gate (a private preview), and the fake answering `ss` with `listening`. */
	async function gated(listening: string) {
		const acc = await account();
		const source = await created(acc);
		const ran: string[] = [];
		boxd.onExec = (id, command) => {
			ran.push(`${id} ${command}`);
			return command.startsWith("ss ")
				? { exitCode: 0, stdout: `${listening}LISTEN 0 511 0.0.0.0:47830 0.0.0.0:*\n`, stderr: "" }
				: { exitCode: 0, stdout: "", stderr: "" };
		};
		const fork = boxd.fork.bind(boxd);
		boxd.fork = async (id, params) => {
			const made = await fork(id, params);
			boxd.routes.set(made.id, { domain: `${made.name}.nyc.boxd.sh`, port: 47830, auto: false, signIn: false });
			return made;
		};
		const made = await holding(ann, source, (r, ctx) =>
			r.fork!({ request: `gated-${Date.now()}`, attached: false }, ctx),
		);
		await phaseIs(made.machine as BoxdMachineId, "ready");
		const id = (await boxdOf(made.machine as BoxdMachineId))!.id;
		return { id, ran, thing: made.machine as BoxdMachineId };
	}

	it("stops and removes the copied gate, and leaves the address closed while an app listens where boxd would find it", async () => {
		const { id, ran, thing } = await gated("LISTEN 0 511 0.0.0.0:3000 0.0.0.0:*\n");
		assert.ok(
			ran.some((one) => one.startsWith(`${id} `) && one.includes("systemctl disable --now boxd-pi-gate.service")),
		);
		assert.deepEqual(
			[boxd.routes.get(id)?.port, boxd.routes.get(id)?.auto],
			[47830, false],
			"nothing answers there: the app on 3000 is not published",
		);
		await holding(ann, thing, async (r) => {
			assert.equal(r.copiedFrom!.value?.closed, true);
			assert.deepEqual(r.copiedFrom!.value?.listening, [{ port: 3000, loopback: false }]);
		});
	});

	it("puts the address back to auto when the app listens on 127.0.0.1 only", async () => {
		const { id, thing } = await gated("LISTEN 0 511 127.0.0.1:5173 0.0.0.0:*\n");
		assert.equal(boxd.routes.get(id)?.auto, true);
		await holding(ann, thing, async (r) => assert.equal(r.copiedFrom!.value?.closed, false));
	});
});

describe("the third review's cases", () => {
	it("keeps a snapshot's machine closed when it carried a gate, whatever its address came back as", async () => {
		const acc = await account();
		const box = await created(acc);
		await holding(ann, box, async (r, ctx) => {
			await r.saveSnapshot!({ name: "gated" }, ctx);
			await until(r.snapshot!, (now) => now?.status === "ready", within("ready", ctx));
		});
		// The machine made from it carries the gate's unit and an app on 0.0.0.0:3000; its address finds its port.
		boxd.onExec = (_id, command) =>
			command.includes("disable --now boxd-pi-gate.service")
				? { exitCode: 0, stdout: "boxd-pi-gate-was-there\n", stderr: "" }
				: command.startsWith("ss ")
					? { exitCode: 0, stdout: "LISTEN 0 511 0.0.0.0:3000 0.0.0.0:*\n", stderr: "" }
					: { exitCode: 0, stdout: "", stderr: "" };
		const from = await machine({ kind: "snapshot", account: acc, snapshot: "gated", hibernateAfterMinutes: 10 });
		await phaseIs(from, "ready");
		const id = (await boxdOf(from))!.id;
		assert.deepEqual([boxd.routes.get(id)?.port, boxd.routes.get(id)?.auto], [47830, false]);
		await holding(ann, from, async (r) => assert.equal(r.copiedFrom!.value?.closed, true));
	});

	it("keeps a snapshot Pi may have saved when it can't tell after a lost answer", async () => {
		const acc = await account();
		const box = await created(acc);
		const save = boxd.saveSnapshot.bind(boxd);
		boxd.saveSnapshot = async (id, name) => {
			await save(id, name);
			boxd.failNext.set("snapshot", new BoxdProblem("unreachable", "network down"));
			throw new BoxdProblem("timedOut", "no answer");
		};
		await holding(ann, box, (r, ctx) => assert.rejects(r.saveSnapshot!({ name: "unsure" }, ctx)));
		await as(ann, async (ctx) => {
			const r = await accountRef(ctx, k.pi, acc);
			assert.deepEqual(
				(await r.snapshots!(ctx)).map((one) => [one.name, one.mine]),
				[["unsure", true]],
				"still Pi's own",
			);
			await r.deleteSnapshot!({ name: "unsure" }, ctx);
		});
		assert.equal(boxd.snapshotsByName.size, 0);
	});

	it("saves one snapshot of a machine at a time, also when two start at once", async () => {
		const acc = await account();
		const box = await created(acc);
		boxd.snapshotReadsPending = 1_000;
		const results = await holding(ann, box, (r, ctx) =>
			Promise.allSettled([r.saveSnapshot!({ name: "one" }, ctx), r.saveSnapshot!({ name: "two" }, ctx)]),
		);
		assert.deepEqual(results.map((one) => one.status).sort(), ["fulfilled", "rejected"]);
		assert.equal(boxd.count("saveSnapshot"), 1);
	});
});
