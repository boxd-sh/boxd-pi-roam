// The two kinds on the server, on Pi Roam's kind server with a fake boxd (`fake-boxd.ts`):
// - a connection keeps the key only in the vault: Edit sees when it was saved, never the key; a Viewer sees the org
//   and region and can't test or change it; a staged key is its stager's alone, and used once;
// - Test connection says which step failed, in plain words, with boxd's words as details;
// - a machine to create is created once after its make, isolated and labelled for its thing; a retry, or a create
//   whose answer was lost, finds the machine by its label and name instead of making another (never a fork or a
//   snapshot's machine, which carry the label); a lasting failure ends in
//   `failed` with its problem, and Try again creates it;
// - attaching needs Edit on the connection, and one machine is one thing in Pi;
// - Delete on boxd deletes only a machine this thing created, by its id, after its name and its label at boxd match;
//   removing a thing from Pi never deletes the machine at boxd.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	until,
	type WorkspaceId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { type PagePerson, refused, within } from "@earendil-works/pi-roam/v1/testing";
import { BoxdProblem } from "../boxd-api.ts";
import {
	BoxdAccount,
	type BoxdAccountId,
	BoxdDraft,
	BoxdMachine,
	type BoxdMachineId,
	type MachineInput,
} from "../contract.ts";
import { FakeBoxd } from "./fake-boxd.ts";
import { type KindWorld, kindWorld } from "./kind-world.ts";
import { testBoxd } from "./test-facet.ts";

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

/** Runs `fn` as `who`. */
function as<T>(who: PagePerson, fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
	return k.host.root(fn, context, { principal: who });
}

/** Stages `key` in `who`'s make draft; its handle. */
function stage(who: PagePerson, key = KEY): Promise<string> {
	return as(who, async (ctx) => (await ctx.get(BoxdDraft, { workspace: k.pi, account: "" })).stageKey({ key }, ctx));
}

/** Makes a connection by `who` with a key they staged. */
async function account(who: PagePerson = ann): Promise<BoxdAccountId> {
	const key = await stage(who);
	return (await k.things.make(
		{
			kind: BoxdAccount.name,
			name: "boxd",
			workspace: k.pi,
			input: { key, org: "acme", region: "nyc" },
			by: { kind: "person", person: who.person },
		},
		context,
	)) as BoxdAccountId;
}

/** Makes a machine thing by `who` with `input`. */
async function machine(input: MachineInput, who: PagePerson = ann): Promise<BoxdMachineId> {
	return (await k.things.make(
		{ kind: BoxdMachine.name, name: "box", workspace: k.pi, input, by: { kind: "person", person: who.person } },
		context,
	)) as BoxdMachineId;
}

/** Holds machine `thing` as `who`. */
function holdingMachine<T>(
	who: PagePerson,
	thing: BoxdMachineId,
	fn: (ref: Awaited<ReturnType<typeof machineRef>>, ctx: Ctx<PiRoamPrincipal>) => Promise<T>,
	where: WorkspaceId = k.pi,
): Promise<T> {
	return as(who, async (ctx) => fn(await machineRef(ctx, where, thing), ctx));
}
function machineRef(ctx: Ctx<PiRoamPrincipal>, workspace: WorkspaceId, thing: BoxdMachineId) {
	return ctx.get(BoxdMachine.contract, { workspace, thing });
}

/** Waits until machine `thing`'s phase is `phase`, as Ann sees it. */
function phaseIs(thing: BoxdMachineId, phase: string) {
	return holdingMachine(ann, thing, (ref, ctx) => until(ref.phase!, (now) => now === phase, within(phase, ctx)));
}

describe("a connection", () => {
	it("keeps the key in the vault only: Edit sees when it was saved, a Viewer sees its place", async () => {
		const thing = await account();
		assert.deepEqual(testBoxd.made, [], "no client is made before one is needed");
		await k.holding(ann, k.pi, thing, async (ref, ctx) => {
			assert.equal(ref.org!.value, "acme");
			assert.ok(ref.keySavedAt!.value > 0);
			assert.equal(JSON.stringify(Object.keys(ref)).includes('key"'), false);
			const result = await ref.test!(ctx);
			assert.equal(result.ok, true);
		});
		assert.deepEqual(
			testBoxd.made.at(-1),
			{ key: KEY, place: { org: "acme", region: "nyc" } },
			"read from the vault",
		);
		const leo = await k.person("Leo");
		await k.role(k.pi, thing, { kind: "person", person: leo.person }, "viewer");
		await k.holding(leo, k.pi, thing, async (ref) => {
			assert.equal(ref.region!.value, "nyc");
			assert.equal(ref.test, undefined, "a Viewer can't test");
			assert.equal(ref.setKey, undefined, "a Viewer can't change the key");
			assert.equal(ref.keySavedAt, undefined);
		});
	});

	it("takes a staged key only from the person who staged it, and only once", async () => {
		const handle = await stage(ann);
		const leo = await k.person("Leo");
		await k.role(k.pi, k.pi, { kind: "person", person: leo.person }, "admin");
		const make = (who: PagePerson) =>
			k.things.make(
				{
					kind: BoxdAccount.name,
					name: "boxd",
					workspace: k.pi,
					input: { key: handle, org: "", region: "" },
					by: { kind: "person", person: who.person },
				},
				context,
			);
		await assert.rejects(make(leo), /no such staged key/);
		await make(ann);
		await assert.rejects(make(ann), /no such staged key/, "used once");
	});

	it("says which step of Test connection failed, in plain words", async () => {
		const thing = await account();
		boxd.failNext.set("list", new BoxdProblem("badKey", "invalid api key"));
		await k.holding(ann, k.pi, thing, async (ref, ctx) => {
			const result = await ref.test!(ctx);
			assert.equal(result.ok, false);
			assert.deepEqual(
				result.steps.map((s) => [s.step, s.ok, s.message.key]),
				[
					["key", false, "badKey"],
					["org", false, "notTested"],
					["machines", false, "notTested"],
				],
			);
			assert.equal(result.steps[0]!.details, "invalid api key");
			// A test of the saved settings tells the connection's problem.
			await until(ref.problem!, (p) => p?.message.key === "badKey", within("the problem", ctx));
		});
	});

	it("refuses a draft to a person without Edit on the connection", async () => {
		const thing = await account();
		const leo = await k.person("Leo");
		await k.role(k.pi, thing, { kind: "person", person: leo.person }, "viewer");
		await as(leo, async (ctx) => {
			await refused(ctx.get(BoxdDraft, { workspace: k.pi, account: thing }));
		});
	});
});

describe("a machine the plugin creates", () => {
	it("is created once after its make, isolated and labelled for its thing", async () => {
		const acc = await account();
		const box = await machine({ kind: "create", account: acc, settings: { size: "2x8", hibernateAfterMinutes: 30 } });
		await phaseIs(box, "ready");
		assert.equal(boxd.count("create"), 1);
		const [made] = [...boxd.machines.values()];
		assert.equal(made!.labels["pi-roam-thing"], box);
		assert.equal(made!.labels["managed-by"], "pi-roam");
		assert.equal(made!.labels.suite, "server", "the operator's labels too");
		assert.match(made!.name, /^t-[0-9a-f]{10}$/);
		assert.equal(made!.hibernateAfter, 1800);
		await holdingMachine(ann, box, async (ref) => {
			assert.equal(ref.origin!.value, "created");
			assert.equal(ref.boxd!.value?.id, made!.id);
		});
	});

	it("finds the machine a create whose answer was lost made, instead of making another", async () => {
		const acc = await account();
		// The create happens at boxd, but its answer never arrives.
		const create = boxd.create.bind(boxd);
		boxd.create = async (params) => {
			await create(params);
			throw new BoxdProblem("timedOut", "no answer");
		};
		const box = await machine({ kind: "create", account: acc, settings: { size: "1x4", hibernateAfterMinutes: 0 } });
		await phaseIs(box, "ready");
		assert.equal(boxd.machines.size, 1, "one machine at boxd");
		assert.equal([...boxd.machines.values()][0]!.hibernateAfter, 0, "the adopted machine gets its hibernation too");
		await holdingMachine(ann, box, async (ref) => assert.equal(ref.boxd!.value?.id, [...boxd.machines.keys()][0]));
	});

	it("ends in failed with its problem when boxd refuses the create, and Try again creates it", async () => {
		const acc = await account();
		boxd.failNext.set("create", new BoxdProblem("noAccess", "quota reached"));
		const box = await machine({ kind: "create", account: acc, settings: { size: "1x4", hibernateAfterMinutes: 10 } });
		await phaseIs(box, "failed");
		await holdingMachine(ann, box, async (ref, ctx) => {
			assert.equal(ref.problem!.value?.message.key, "noAccess");
			assert.equal(ref.problem!.value?.details, "quota reached");
			await ref.retryCreate!(ctx);
			await until(ref.phase!, (now) => now === "ready", within("ready", ctx));
		});
		assert.equal(boxd.machines.size, 1);
	});
});

describe("forks and machines made from a snapshot, which carry their source's labels", () => {
	/** A copy of machine `of` at boxd under another id and name, labels and all, as a fork or a snapshot's machine. */
	function copyOf(of: { readonly labels: Readonly<Record<string, string>> }, id: string) {
		return boxd.add({ id, name: `copy-${id}`, labels: { ...of.labels } });
	}

	it("a create whose answer was lost makes a new machine when only a copy of the first is left, never adopting it", async () => {
		const acc = await account();
		// boxd makes the machine and the answer is lost; meanwhile someone forked it and deleted the original.
		const create = boxd.create.bind(boxd);
		let tries = 0;
		boxd.create = async (params) => {
			tries++;
			const made = await create(params);
			if (tries > 1) return made;
			copyOf(made, "fork-1");
			boxd.machines.delete(made.id);
			throw new BoxdProblem("timedOut", "no answer");
		};
		const box = await machine({ kind: "create", account: acc, settings: { size: "1x4", hibernateAfterMinutes: 10 } });
		await phaseIs(box, "ready");
		await holdingMachine(ann, box, async (ref) => {
			assert.notEqual(ref.boxd!.value?.id, "fork-1", "the fork is somebody's own machine");
			assert.match(ref.boxd!.value?.name ?? "", /^t-[0-9a-f]{10}$/);
		});
		assert.equal(boxd.machines.has("fork-1"), true);
	});

	it("Try again after a failed create adopts no copy, and Delete at boxd never reaches one", async () => {
		const acc = await account();
		boxd.failNext.set("create", new BoxdProblem("noAccess", "quota reached"));
		const box = await machine({ kind: "create", account: acc, settings: { size: "1x4", hibernateAfterMinutes: 10 } });
		await phaseIs(box, "failed");
		// A machine made from a snapshot of some machine this thing once had: its labels name this thing.
		copyOf({ labels: { "managed-by": "pi-roam", "pi-roam-thing": box } }, "snap-1");
		await holdingMachine(ann, box, async (ref, ctx) => {
			await ref.retryCreate!(ctx);
			await until(ref.phase!, (now) => now === "ready", within("ready", ctx));
			assert.notEqual(ref.boxd!.value?.id, "snap-1");
			await ref.deleteOnBoxd!({ name: ref.boxd!.value!.name }, ctx);
		});
		assert.equal(boxd.machines.has("snap-1"), true, "the copy stays");
		assert.equal(boxd.count("delete"), 1);
	});

	it("a thing removed while its create ran deletes its own new machine, never a copy", async () => {
		const acc = await account();
		const gate = Promise.withResolvers<void>();
		const started = Promise.withResolvers<void>();
		const create = boxd.create.bind(boxd);
		boxd.create = async (params) => {
			started.resolve();
			await gate.promise;
			// The create's answer is lost; a copy labelled for this thing is all a lookup could find.
			const made = await create(params);
			copyOf(made, "fork-2");
			boxd.machines.delete(made.id);
			throw new BoxdProblem("timedOut", "no answer");
		};
		const box = await machine({ kind: "create", account: acc, settings: { size: "1x4", hibernateAfterMinutes: 10 } });
		await started.promise;
		await k.things.remove({ workspace: k.pi, thing: box }, context);
		const lists = boxd.count("list");
		gate.resolve();
		// The lookup after the lost answer, then any delete it would start.
		const deadline = Date.now() + 10_000;
		while (boxd.count("list") === lists && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
		await new Promise((r) => setTimeout(r, 50));
		assert.equal(boxd.machines.has("fork-2"), true, "the copy is never deleted as an orphan");
		assert.equal(boxd.count("delete"), 0);
	});

	it("a create retried after the name prefix changed finds the machine the first try made", async () => {
		const acc = await account();
		// boxd makes the machine, the answer is lost and the next listing doesn't show it yet, so the try fails; the
		// server then runs with another prefix, as after a restart, and the retry looks again.
		const create = boxd.create.bind(boxd);
		const list = boxd.list.bind(boxd);
		boxd.create = async (params) => {
			await create(params);
			testBoxd.prefix = "u-";
			boxd.create = create;
			boxd.list = async () => {
				boxd.list = list;
				return [];
			};
			throw new BoxdProblem("timedOut", "no answer");
		};
		const box = await machine({ kind: "create", account: acc, settings: { size: "1x4", hibernateAfterMinutes: 10 } });
		await phaseIs(box, "ready");
		assert.equal(boxd.machines.size, 1, "one machine at boxd");
		await holdingMachine(ann, box, async (ref) => assert.match(ref.boxd!.value?.name ?? "", /^t-[0-9a-f]{10}$/));
	});

	it("Delete at boxd deletes a machine Pi created that was renamed at boxd, by its id", async () => {
		const acc = await account();
		const box = await machine({ kind: "create", account: acc, settings: { size: "1x4", hibernateAfterMinutes: 10 } });
		await phaseIs(box, "ready");
		const made = [...boxd.machines.values()][0]!;
		boxd.machines.set(made.id, { ...made, name: "renamed" });
		await holdingMachine(ann, box, async (ref, ctx) => {
			// The name Pi has on record, as its Settings show it until a Refresh.
			await ref.deleteOnBoxd!({ name: made.name }, ctx);
			await until(ref.phase!, (now) => now === "deleted", within("deleted", ctx));
		});
		assert.equal(boxd.machines.has(made.id), false);
	});
});

describe("attaching", () => {
	it("needs Edit on the connection, and keeps the machine's facts", async () => {
		const acc = await account();
		const existing = boxd.add({ id: "m-1", name: "builder", labels: {} });
		const leo = await k.person("Leo");
		await k.role(k.pi, k.pi, { kind: "person", person: leo.person }, "editor");
		await k.role(k.pi, acc, { kind: "person", person: leo.person }, "viewer");
		await assert.rejects(
			machine({ kind: "attach", account: acc, machine: existing.id }, leo),
			/may not use this connection/,
		);
		const box = await machine({ kind: "attach", account: acc, machine: existing.id });
		await holdingMachine(ann, box, async (ref) => {
			assert.equal(ref.origin!.value, "attached");
			assert.equal(ref.boxd!.value?.name, "builder");
			assert.equal(ref.phase!.value, "ready");
		});
	});
	it("refuses a machine that is already a machine in Pi, until that thing is removed", async () => {
		const acc = await account();
		const existing = boxd.add({ id: "m-1", name: "builder", labels: {} });
		const first = await machine({ kind: "attach", account: acc, machine: existing.id });
		await assert.rejects(machine({ kind: "attach", account: acc, machine: existing.id }), /already a machine in Pi/);
		const created = await machine({
			kind: "create",
			account: acc,
			settings: { size: "1x4", hibernateAfterMinutes: 10 },
		});
		await phaseIs(created, "ready");
		const made = [...boxd.machines.values()].find((m) => m.labels["pi-roam-thing"] === created)!;
		await assert.rejects(machine({ kind: "attach", account: acc, machine: made.id }), /already a machine in Pi/);
		await k.things.remove({ workspace: k.pi, thing: first }, context);
		const again = await machine({ kind: "attach", account: acc, machine: existing.id });
		await holdingMachine(ann, again, async (ref) => assert.equal(ref.boxd!.value?.id, "m-1"));
	});
});

describe("deleting", () => {
	it("deletes at boxd only a machine this thing created, by its id, once its name is typed", async () => {
		const acc = await account();
		const attached = await machine({ kind: "attach", account: acc, machine: boxd.add({ id: "m-1" }).id });
		await holdingMachine(ann, attached, async (ref, ctx) => {
			await assert.rejects(ref.deleteOnBoxd!({ name: "m-m-1" }, ctx), /only machines the plugin created/);
		});
		const box = await machine({ kind: "create", account: acc, settings: { size: "1x4", hibernateAfterMinutes: 10 } });
		await phaseIs(box, "ready");
		const made = [...boxd.machines.values()].find((m) => m.labels["pi-roam-thing"] === box)!;
		await holdingMachine(ann, box, async (ref, ctx) => {
			await assert.rejects(ref.deleteOnBoxd!({ name: "another" }, ctx), /name typed/);
			assert.equal(boxd.count("delete"), 0);
			await ref.deleteOnBoxd!({ name: made.name }, ctx);
			await until(ref.phase!, (now) => now === "deleted", within("deleted", ctx));
		});
		assert.equal(boxd.machines.has(made.id), false);
		assert.equal(boxd.machines.has("m-1"), true, "the attached machine stays");
	});

	it("refuses when the machine at boxd is labelled for another thing", async () => {
		const acc = await account();
		const box = await machine({ kind: "create", account: acc, settings: { size: "1x4", hibernateAfterMinutes: 10 } });
		await phaseIs(box, "ready");
		const made = [...boxd.machines.values()][0]!;
		boxd.machines.set(made.id, { ...made, labels: { ...made.labels, "pi-roam-thing": "someone else" } });
		await holdingMachine(ann, box, async (ref, ctx) => {
			await assert.rejects(ref.deleteOnBoxd!({ name: made.name }, ctx), /label names another thing/);
		});
		assert.equal(boxd.count("delete"), 0);
	});

	it("never deletes at boxd when the thing is removed from Pi", async () => {
		const acc = await account();
		const box = await machine({ kind: "create", account: acc, settings: { size: "1x4", hibernateAfterMinutes: 10 } });
		await phaseIs(box, "ready");
		await k.things.remove({ workspace: k.pi, thing: box }, context);
		await k.things.remove({ workspace: k.pi, thing: acc }, context);
		assert.equal(boxd.count("delete"), 0);
		assert.equal(boxd.machines.size, 1);
	});

	it("lets only a person with Delete on boxd (Admin) delete", async () => {
		const acc = await account();
		const box = await machine({ kind: "create", account: acc, settings: { size: "1x4", hibernateAfterMinutes: 10 } });
		await phaseIs(box, "ready");
		const leo = await k.person("Leo");
		await k.role(k.pi, box, { kind: "person", person: leo.person }, "editor");
		await holdingMachine(leo, box, async (ref) => {
			assert.equal(ref.deleteOnBoxd, undefined, "an Editor can't");
			assert.notEqual(ref.refresh, undefined, "an Editor refreshes");
		});
	});
});

describe("a machine's state", () => {
	it("stays usable when boxd doesn't find it once: a problem, not a deleted machine", async () => {
		const acc = await account();
		const box = await machine({ kind: "create", account: acc, settings: { size: "1x4", hibernateAfterMinutes: 10 } });
		await phaseIs(box, "ready");
		const made = [...boxd.machines.values()][0]!;
		boxd.failNext.set("get", new BoxdProblem("notFound", "no such machine in this org"));
		await holdingMachine(ann, box, async (ref, ctx) => {
			await assert.rejects(ref.refresh!(ctx));
			await until(ref.problem!, (p) => p?.message.key === "notFound", within("the problem", ctx));
			assert.equal(ref.phase!.value, "ready", "not deleted");
			await ref.refresh!(ctx);
			await until(ref.problem!, (p) => p === null, within("the problem cleared", ctx));
			await ref.deleteOnBoxd!({ name: made.name }, ctx);
		});
		assert.equal(boxd.machines.size, 0, "still deletable through the plugin");
	});

	it("offers Try again again when a retried create fails on a passing problem", async () => {
		const acc = await account();
		boxd.failNext.set("create", new BoxdProblem("noAccess", "quota reached"));
		const box = await machine({ kind: "create", account: acc, settings: { size: "1x4", hibernateAfterMinutes: 10 } });
		await phaseIs(box, "failed");
		boxd.failNext.set("create", new BoxdProblem("unreachable", "connection reset"));
		await holdingMachine(ann, box, async (ref, ctx) => {
			await assert.rejects(ref.retryCreate!(ctx));
			await until(ref.phase!, (now) => now === "failed", within("failed again, not stuck creating", ctx));
			assert.equal(ref.problem!.value?.message.key, "unreachable");
		});
	});
});

describe("the second review's cases", () => {
	it("refuses a blank or spaced key, so the SDK never falls back to the server's own credentials", async () => {
		await assert.rejects(stage(ann, "        "), /no API key/);
		await assert.rejects(stage(ann, "spaced test value"), /no API key/);
	});

	it("ends a create boxd rate-limits or refuses for quota in failed, without retrying it", async () => {
		const acc = await account();
		boxd.failNext.set("create", new BoxdProblem("rateLimited", "org quota reached"));
		const box = await machine({ kind: "create", account: acc, settings: { size: "1x4", hibernateAfterMinutes: 10 } });
		await phaseIs(box, "failed");
		await holdingMachine(ann, box, async (ref) => assert.equal(ref.problem!.value?.message.key, "rateLimited"));
		assert.equal(boxd.count("create"), 1);
		assert.equal(boxd.machines.size, 0);
	});

	it("deletes a machine whose thing was removed while its create ran", async () => {
		const acc = await account();
		const gate = Promise.withResolvers<void>();
		const started = Promise.withResolvers<void>();
		const create = boxd.create.bind(boxd);
		boxd.create = async (params) => {
			started.resolve();
			await gate.promise;
			return create(params);
		};
		const box = await machine({ kind: "create", account: acc, settings: { size: "1x4", hibernateAfterMinutes: 10 } });
		await started.promise;
		await k.things.remove({ workspace: k.pi, thing: box }, context);
		gate.resolve();
		const deadline = Date.now() + 10_000;
		while (boxd.count("delete") === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
		assert.equal(boxd.count("create"), 1);
		assert.equal(boxd.count("delete"), 1);
		assert.equal(boxd.machines.size, 0, "no machine left that Pi can't reach");
	});

	it("deletes a machine whose thing was removed after boxd made it, before it was ready", async () => {
		const acc = await account();
		const gate = Promise.withResolvers<void>();
		const started = Promise.withResolvers<void>();
		const set = boxd.setHibernateAfter.bind(boxd);
		boxd.setHibernateAfter = async (id, seconds) => {
			started.resolve();
			await gate.promise;
			return set(id, seconds);
		};
		const box = await machine({ kind: "create", account: acc, settings: { size: "1x4", hibernateAfterMinutes: 10 } });
		await started.promise;
		await k.things.remove({ workspace: k.pi, thing: box }, context);
		gate.resolve();
		const deadline = Date.now() + 10_000;
		while (boxd.machines.size > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
		assert.equal(boxd.count("create"), 1);
		assert.equal(boxd.machines.size, 0, "no machine left that Pi can't reach");
	});

	it("shows the machine's name when a create fails after boxd made it", async () => {
		const acc = await account();
		boxd.failNext.set("setHibernateAfter", new BoxdProblem("noAccess", "not allowed"));
		const box = await machine({ kind: "create", account: acc, settings: { size: "1x4", hibernateAfterMinutes: 10 } });
		await phaseIs(box, "failed");
		const made = [...boxd.machines.values()][0]!;
		await holdingMachine(ann, box, async (ref) => assert.equal(ref.boxd!.value?.name, made.name));
	});

	it("deletes again a machine marked deleted whose delete was cut short", async () => {
		const acc = await account();
		const box = await machine({ kind: "create", account: acc, settings: { size: "1x4", hibernateAfterMinutes: 10 } });
		await phaseIs(box, "ready");
		const made = [...boxd.machines.values()][0]!;
		// As a server stopped between marking it deleted and boxd's delete: marked, still running at boxd.
		const hang = Promise.withResolvers<void>();
		boxd.delete = () => hang.promise;
		const stop = new AbortController();
		const cut = holdingMachine(ann, box, (ref, ctx) =>
			ref.deleteOnBoxd!({ name: made.name }, withAbortSignal(stop.signal, ctx)),
		).catch(() => {});
		await phaseIs(box, "deleted");
		stop.abort();
		await cut;
		boxd.delete = FakeBoxd.prototype.delete.bind(boxd);
		await holdingMachine(ann, box, async (ref, ctx) => {
			await ref.deleteOnBoxd!({ name: made.name }, ctx);
			await until(ref.boxd!, (now) => now?.status === "destroyed", within("destroyed", ctx));
		});
		assert.equal(boxd.machines.has(made.id), false);
		hang.resolve();
	});
});
