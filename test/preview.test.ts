// The live preview on the server against the fake boxd: opening points the main address at the preview's gate (private,
// a new key each time) and closing puts back what it reached before and stops the gate; public only as a person chose
// (an agent's `public` asks them); an attached machine only after a person confirmed it; one port at a time; an open
// link refused for an app on 127.0.0.1 alone; a removed thing's address put back; a machine gone at boxd forgotten; only
// people with Edit on the machine.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { type Ctx, BACKGROUND_CONTEXT as context, type PiRoamPrincipal, until } from "@earendil-works/pi-roam/v1";
import { type PagePerson, within } from "@earendil-works/pi-roam/v1/testing";
import { BoxdAccess } from "../access.ts";
import { BoxdProblem } from "../boxd-api.ts";
import {
	BoxdAccount,
	type BoxdAccountId,
	BoxdDraft,
	BoxdMachine,
	type BoxdMachineId,
	BoxdPreviews,
	type MachineInput,
} from "../contract.ts";
import { GATE_COOKIE, GATE_PORT, keyHash } from "../gate.ts";
import { challenged, framable, listeningIn, portsIn, titleIn } from "../preview.ts";
import { FakeBoxd } from "./fake-boxd.ts";
import { type FakeGate, fakeGates, gateHash } from "./fake-gate.ts";
import { type KindWorld, kindWorld } from "./kind-world.ts";
import { testBoxd } from "./test-facet.ts";

let k: KindWorld["k"];
let boxd: FakeBoxd;
let ann: PagePerson;
let world: KindWorld;
/** What `ss` prints for each port, as the machine's listening sockets. */
let sockets: Record<number, string>;
/** Each machine's gate. */
let gates: Map<string, FakeGate>;

beforeEach(async () => {
	boxd = new FakeBoxd();
	sockets = {};
	({ gates, onExec: boxd.onExec } = fakeGates(boxd, (_id, command) => {
		const port = Number(/sport = :(\d+)/.exec(command)?.[1]);
		return { exitCode: 0, stdout: sockets[port] ?? "", stderr: "" };
	}));
	world = await kindWorld(boxd);
	({ k, ann } = world);
});
afterEach(() => world.close());

function as<T>(who: PagePerson, fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
	return k.host.root(fn, context, { principal: who });
}

async function account(): Promise<BoxdAccountId> {
	const key = await as(ann, async (ctx) =>
		(await ctx.get(BoxdDraft, { workspace: k.pi, account: "" })).stageKey({ key: "test-key-0123456789" }, ctx),
	);
	return (await k.things.make(
		{
			kind: BoxdAccount.name,
			name: "boxd",
			workspace: k.pi,
			input: { key, org: "acme", region: "nyc" },
			by: { kind: "person", person: ann.person },
		},
		context,
	)) as BoxdAccountId;
}

async function machine(input: MachineInput): Promise<BoxdMachineId> {
	const thing = (await k.things.make(
		{ kind: BoxdMachine.name, name: "box", workspace: k.pi, input, by: { kind: "person", person: ann.person } },
		context,
	)) as BoxdMachineId;
	await as(ann, async (ctx) => {
		const ref = await ctx.get(BoxdMachine.contract, { workspace: k.pi, thing });
		await until(ref.phase!, (now) => now === "ready", within("ready", ctx));
	});
	return thing;
}

/** A machine the plugin created; its thing and boxd id. */
async function created(): Promise<{ thing: BoxdMachineId; id: string }> {
	const thing = await machine({
		kind: "create",
		account: await account(),
		settings: { size: "1x4", hibernateAfterMinutes: 10 },
	});
	return { thing, id: [...boxd.machines.keys()].at(-1)! };
}

/** The Preview panel's remote on `thing`, as `who`. */
function panel<T>(
	thing: BoxdMachineId,
	fn: (ref: Awaited<ReturnType<typeof previewsRef>>, ctx: Ctx<PiRoamPrincipal>) => Promise<T>,
	who: PagePerson = ann,
): Promise<T> {
	return as(who, async (ctx) => fn(await previewsRef(ctx, thing), ctx));
}
function previewsRef(ctx: Ctx<PiRoamPrincipal>, machine: BoxdMachineId) {
	return ctx.get(BoxdPreviews, { workspace: k.pi, machine });
}

/** The access object, as the server (Pi's port forwards and the agents' tools reach it so). */
function server<T>(fn: (access: Awaited<ReturnType<typeof accessRef>>) => Promise<T>): Promise<T> {
	return k.host.root(async (ctx) => fn(await accessRef(ctx)), context);
}
function accessRef(ctx: Ctx<PiRoamPrincipal>) {
	return ctx.get(BoxdAccess, {});
}

const AGENT = { kind: "agent", session: "s-1", conversation: "c-1" } as const;

/** The key in a private link. */
function keyIn(link: string): string {
	return link.slice(link.indexOf("#") + 1);
}

describe("a preview", () => {
	it("is private: the address points at the gate, set to the app's port and the key's SHA-256, and a close stops it", async () => {
		const { thing, id } = await created();
		// On loopback alone: the gate reaches it there.
		sockets[5173] = "LISTEN 0 511 [::1]:5173 [::]:*";
		const view = await panel(thing, (ref, ctx) => ref.open({ port: 5173, attached: false, replace: false }, ctx));
		assert.equal(view.port, 5173);
		assert.equal(view.private, true);
		assert.match(view.url, /^https:\/\/.+\.nyc\.boxd\.sh$/);
		assert.deepEqual([boxd.routes.get(id)?.port, boxd.routes.get(id)?.auto], [GATE_PORT, false]);
		const config = JSON.parse(gates.get(id)!.config);
		assert.deepEqual(
			{ port: config.port, domain: config.domain, host: config.host },
			{ port: 5173, domain: new URL(view.url).host, host: boxd.machines.get(id)!.name },
		);
		assert.equal(gates.get(id)?.active, true);
		const link = await panel(thing, (ref, ctx) => ref.link(ctx));
		assert.match(link, /^https:\/\/.+\.nyc\.boxd\.sh\/__boxd-pi\/open#[A-Za-z0-9_-]{43}$/);
		assert.equal(gateHash(gates, id), keyHash(keyIn(link)), "the gate has the key's SHA-256");
		assert.ok(![...boxd.files.values()].some((bytes) => new TextDecoder().decode(bytes).includes(keyIn(link))));
		assert.equal(await panel(thing, (ref, ctx) => ref.link(ctx)), link, "the same key while it is open");
		await panel(thing, (ref, ctx) => ref.close(ctx));
		assert.equal(boxd.routes.get(id)?.auto, true, "back to finding the port itself");
		assert.equal(gates.has(id), false, "the gate stopped and removed");
		await panel(thing, async (ref) => assert.equal(ref.preview.value, null));
		await assert.rejects(
			panel(thing, (ref, ctx) => ref.link(ctx)),
			/no private preview/,
		);
	});

	it("makes a new key for every preview opened and for New link: the old one stops working", async () => {
		const { thing, id } = await created();
		await panel(thing, (ref, ctx) => ref.open({ port: 5173, attached: false, replace: false }, ctx));
		const first = await panel(thing, (ref, ctx) => ref.link(ctx));
		const second = await panel(thing, (ref, ctx) => ref.newLink(ctx));
		assert.notEqual(second, first);
		assert.equal(gateHash(gates, id), keyHash(keyIn(second)));
		assert.equal(await panel(thing, (ref, ctx) => ref.link(ctx)), second);
		await panel(thing, (ref, ctx) => ref.close(ctx));
		await panel(thing, (ref, ctx) => ref.open({ port: 5173, attached: false, replace: false }, ctx));
		const third = await panel(thing, (ref, ctx) => ref.link(ctx));
		assert.ok(third !== first && third !== second);
		assert.equal(gateHash(gates, id), keyHash(keyIn(third)));
	});

	it("puts the gate right when the panel checks it, and passes the key as a cookie", async () => {
		const { thing, id } = await created();
		await panel(thing, (ref, ctx) => ref.open({ port: 5173, attached: false, replace: false }, ctx));
		const link = await panel(thing, (ref, ctx) => ref.link(ctx));
		// As after a reboot or a restore: the gate stopped, its settings older.
		gates.set(id, { ...gates.get(id)!, active: false, config: "" });
		const asked: (string | undefined)[] = [];
		testBoxd.fetch = async (_url, init) => {
			asked.push(init.headers?.cookie);
			return new Response("<title>Shop</title>", { status: 200 });
		};
		const found = await panel(thing, (ref, ctx) => ref.check(ctx));
		assert.equal(found.answer?.title, "Shop");
		assert.deepEqual(asked, [`${GATE_COOKIE}=${keyIn(link)}`]);
		assert.equal(gates.get(id)?.active, true);
		assert.equal(gateHash(gates, id), keyHash(keyIn(link)));
		// Just after a boot: systemd says it runs, Node doesn't listen yet. The check waits for it, restarting nothing.
		const gate = gates.get(id)!;
		const [starts, waits] = [gate.starts, gate.waits ?? 0];
		gate.listening = false;
		await panel(thing, (ref, ctx) => ref.check(ctx));
		assert.deepEqual([gate.starts, gate.waits], [starts, waits + 1]);
	});

	it("switches the gate to another port with a new key, and puts back a port the address was pinned to", async () => {
		const { thing, id } = await created();
		await boxd.setRoutePort(id, 3000);
		await panel(thing, (ref, ctx) => ref.open({ port: 5173, attached: false, replace: false }, ctx));
		const first = await panel(thing, (ref, ctx) => ref.link(ctx));
		await assert.rejects(
			panel(thing, (ref, ctx) => ref.open({ port: 8080, attached: false, replace: false }, ctx)),
			/port 5173 is previewed/,
		);
		await panel(thing, (ref, ctx) => ref.open({ port: 8080, attached: false, replace: true }, ctx));
		assert.equal(boxd.routes.get(id)?.port, GATE_PORT);
		assert.equal(JSON.parse(gates.get(id)!.config).port, 8080);
		assert.notEqual(await panel(thing, (ref, ctx) => ref.link(ctx)), first);
		await panel(thing, (ref, ctx) => ref.close(ctx));
		assert.deepEqual([boxd.routes.get(id)?.port, boxd.routes.get(id)?.auto], [3000, false]);
	});

	it("opens on an attached machine only once a person confirmed it, and never for an agent", async () => {
		const acc = await account();
		boxd.add({ id: "att-1", name: "theirs", isolated: false });
		const thing = await machine({ kind: "attach", account: acc, machine: "att-1" });
		await panel(thing, async (ref) => assert.equal(ref.attached.value, true));
		await assert.rejects(
			panel(thing, (ref, ctx) => ref.open({ port: 5173, attached: false, replace: false }, ctx)),
			/attached/,
		);
		await assert.rejects(
			server((access) =>
				access.previewOpen({ thing, port: 5173, by: AGENT, attached: false, replace: false }, context),
			),
			/attached/,
		);
		assert.equal(boxd.count("setRoutePort"), 0, "nothing changed on their machine");
		assert.equal(gates.has("att-1"), false);
		await panel(thing, (ref, ctx) => ref.open({ port: 5173, attached: true, replace: false }, ctx));
		assert.equal(boxd.routes.get("att-1")?.port, GATE_PORT);
		await panel(thing, (ref, ctx) => ref.close(ctx));
		assert.equal(boxd.routes.get("att-1")?.auto, true);
		assert.equal(gates.has("att-1"), false);
	});

	it("opens private for an agent; an agent's public asks the person, who makes it public or keeps it private", async () => {
		const { thing, id } = await created();
		const open = (pub: boolean | undefined, by: typeof AGENT | { kind: "person"; person: string } = AGENT) =>
			server((access) =>
				access.previewOpen(
					{
						thing,
						port: 5173,
						...(pub === undefined ? {} : { public: pub }),
						by,
						attached: false,
						replace: false,
					},
					context,
				),
			);
		const opened = await open(undefined);
		assert.deepEqual([opened.private, opened.askPublic], [true, false]);
		assert.deepEqual(opened.opened, AGENT);
		assert.equal(boxd.routes.get(id)?.port, GATE_PORT);
		const asked = await open(true);
		assert.deepEqual([asked.private, asked.askPublic], [true, true], "still private: the person decides");
		assert.equal(boxd.routes.get(id)?.port, GATE_PORT);
		await panel(thing, async (ref) => assert.equal(ref.preview.value?.askPublic, true));
		// Keep private answers the ask.
		const kept = await panel(thing, (ref, ctx) => ref.setPublic({ public: false }, ctx));
		assert.deepEqual([kept.private, kept.askPublic], [true, false]);
		// An app on 127.0.0.1 alone can't be an open link.
		sockets[5173] = "LISTEN 0 511 127.0.0.1:5173 0.0.0.0:*";
		await assert.rejects(
			panel(thing, (ref, ctx) => ref.setPublic({ public: true }, ctx)),
			/127\.0\.0\.1 only/,
		);
		sockets[5173] = "LISTEN 0 511 0.0.0.0:5173 0.0.0.0:*";
		const made = await panel(thing, (ref, ctx) => ref.setPublic({ public: true }, ctx));
		assert.deepEqual([made.private, made.askPublic], [false, false]);
		assert.equal(boxd.routes.get(id)?.port, 5173);
		assert.equal(gates.has(id), false, "the gate stopped");
		await assert.rejects(
			panel(thing, (ref, ctx) => ref.link(ctx)),
			/no private preview/,
		);
		// An agent opening the port again keeps what the person chose.
		assert.equal((await open(undefined)).private, false);
		const back = await panel(thing, (ref, ctx) => ref.setPublic({ public: false }, ctx));
		assert.equal(back.private, true);
		assert.equal(boxd.routes.get(id)?.port, GATE_PORT);
		assert.equal(gateHash(gates, id), keyHash(keyIn(await panel(thing, (ref, ctx) => ref.link(ctx)))));
		// A person's public (Pi's Settings) opens an open link at once.
		assert.equal((await open(true, { kind: "person", person: ann.person })).private, false);
		assert.equal(boxd.routes.get(id)?.port, 5173);
	});

	it("leaves a public preview as it was when the gate can't start (no Node.js)", async () => {
		const { thing, id } = await created();
		sockets[5173] = "LISTEN 0 511 0.0.0.0:5173 0.0.0.0:*";
		const person = { kind: "person", person: ann.person } as const;
		const open = (pub: boolean) =>
			server((access) =>
				access.previewOpen(
					{ thing, port: 5173, public: pub, by: person, attached: false, replace: false },
					context,
				),
			);
		assert.equal((await open(true)).private, false);
		const exec = boxd.onExec;
		boxd.onExec = (machine, command) => {
			const answer = exec(machine, command);
			return command.includes('echo "node=')
				? { ...answer, stdout: answer.stdout.replace(/^node=.*$/m, "node=") }
				: answer;
		};
		await assert.rejects(open(false), /needs Node\.js/);
		await panel(thing, async (ref) => assert.equal(ref.preview.value?.private, false, "still says Public, as it is"));
		assert.equal(boxd.routes.get(id)?.port, 5173);
		assert.equal(gates.get(id)?.active ?? false, false);
	});

	it("never shows Private over an open link when an address change fails, and a second try puts it right", async () => {
		const { thing, id } = await created();
		sockets[5173] = "LISTEN 0 511 0.0.0.0:5173 0.0.0.0:*";
		await panel(thing, (ref, ctx) => ref.open({ port: 5173, attached: false, replace: false }, ctx));
		const link = await panel(thing, (ref, ctx) => ref.link(ctx));
		const make = (pub: boolean) => panel(thing, (ref, ctx) => ref.setPublic({ public: pub }, ctx));
		// Refused: nothing changed, still private, the same link.
		boxd.failNext.set("setRoutePort", new BoxdProblem("refused", "no"));
		await assert.rejects(make(true));
		await panel(thing, async (ref) => assert.equal(ref.preview.value?.private, true));
		assert.equal(boxd.routes.get(id)?.port, GATE_PORT);
		assert.equal(await panel(thing, (ref, ctx) => ref.link(ctx)), link);
		// No answer: it may be an open link now, so the panel says Public; asking again points the address at the app.
		boxd.failNext.set("setRoutePort", new BoxdProblem("timedOut", "no answer from boxd within 60 s"));
		await assert.rejects(make(true));
		await panel(thing, async (ref) => assert.equal(ref.preview.value?.private, false));
		assert.equal((await make(true)).private, false);
		assert.equal(boxd.routes.get(id)?.port, 5173);
		// Make private refused: still public, and no gate left behind.
		boxd.failNext.set("setRoutePort", new BoxdProblem("refused", "no"));
		await assert.rejects(make(false));
		await panel(thing, async (ref) => assert.equal(ref.preview.value?.private, false));
		assert.equal(boxd.routes.get(id)?.port, 5173);
		assert.equal(gates.has(id), false);
	});

	it("puts a private preview's address back at the gate when the panel checks it", async () => {
		const { thing, id } = await created();
		await panel(thing, (ref, ctx) => ref.open({ port: 5173, attached: false, replace: false }, ctx));
		// As if an address change from before had landed late.
		await boxd.setRoutePort(id, 5173);
		await panel(thing, (ref, ctx) => ref.check(ctx));
		assert.equal(boxd.routes.get(id)?.port, GATE_PORT);
	});

	it("runs a check's gate repair in the machine's turn: a close beside it leaves no gate", async () => {
		const { thing, id } = await created();
		await panel(thing, (ref, ctx) => ref.open({ port: 5173, attached: false, replace: false }, ctx));
		const exec = boxd.exec.bind(boxd);
		// The check's look at the gate is slow; the close comes while it looks.
		boxd.exec = async (machine, command) => {
			if (command.includes('echo "node=')) await new Promise((r) => setTimeout(r, 200));
			return exec(machine, command);
		};
		gates.get(id)!.active = false;
		const checking = panel(thing, (ref, ctx) => ref.check(ctx));
		await new Promise((r) => setTimeout(r, 50));
		await panel(thing, (ref, ctx) => ref.close(ctx));
		await checking;
		assert.equal(gates.has(id), false, "no gate after the close");
		assert.equal(boxd.routes.get(id)?.auto, true);
	});

	it("never changes an address that asks for a boxd sign-in, and puts no gate there", async () => {
		const { thing, id } = await created();
		boxd.routes.set(id, { domain: "box.nyc.boxd.sh", port: 8000, auto: true, signIn: true });
		await assert.rejects(
			server((access) =>
				access.previewOpen(
					{ thing, port: 5173, public: true, by: AGENT, attached: false, replace: false },
					context,
				),
			),
			/sign-in/,
		);
		const view = await panel(thing, (ref, ctx) => ref.open({ port: 5173, attached: false, replace: false }, ctx));
		assert.deepEqual([view.signIn, view.private], [true, false]);
		assert.equal(boxd.routes.get(id)?.signIn, true);
		assert.equal(boxd.routes.get(id)?.port, 5173);
		assert.equal(gates.has(id), false);
		await assert.rejects(
			panel(thing, (ref, ctx) => ref.setPublic({ public: false }, ctx)),
			/sign-in/,
		);
	});

	it("refuses an open link to an app on 127.0.0.1 alone, with what to do, and the gate's own port", async () => {
		const { thing, id } = await created();
		sockets[5173] = "LISTEN 0 511 127.0.0.1:5173 0.0.0.0:*\nLISTEN 0 511 [::1]:5173 [::]:*";
		await assert.rejects(
			server((access) =>
				access.previewOpen(
					{
						thing,
						port: 5173,
						public: true,
						by: { kind: "person", person: ann.person },
						attached: false,
						replace: false,
					},
					context,
				),
			),
			/127\.0\.0\.1 only/,
		);
		assert.equal(boxd.routes.get(id)?.auto ?? true, true, "the address unchanged");
		await assert.rejects(
			panel(thing, (ref, ctx) => ref.open({ port: GATE_PORT, attached: false, replace: false }, ctx)),
			/preview's own/,
		);
		await panel(thing, (ref, ctx) => ref.open({ port: 5173, attached: false, replace: false }, ctx));
		assert.equal(boxd.routes.get(id)?.port, GATE_PORT);
	});

	it("wakes a hibernated machine before it points its address", async () => {
		const { thing, id } = await created();
		await boxd.hibernate(id);
		await panel(thing, (ref, ctx) => ref.open({ port: 5173, attached: false, replace: false }, ctx));
		assert.equal(boxd.machines.get(id)?.status, "running");
	});

	it("puts the address back and stops the gate when the machine is removed from Pi", async () => {
		const { thing, id } = await created();
		await panel(thing, (ref, ctx) => ref.open({ port: 5173, attached: false, replace: false }, ctx));
		await k.things.remove({ workspace: k.pi, thing }, context);
		const deadline = Date.now() + 5000;
		while ((boxd.routes.get(id)?.auto !== true || gates.has(id)) && Date.now() < deadline)
			await new Promise((r) => setTimeout(r, 20));
		assert.equal(boxd.routes.get(id)?.auto, true);
		assert.equal(gates.has(id), false);
	});

	it("forgets the preview of a machine deleted at boxd", async () => {
		const { thing, id } = await created();
		await panel(thing, (ref, ctx) => ref.open({ port: 5173, attached: false, replace: false }, ctx));
		boxd.machines.delete(id);
		await panel(thing, (ref, ctx) => ref.close(ctx));
		await panel(thing, async (ref) => assert.equal(ref.preview.value, null));
	});

	it("forgets the preview of a machine deleted through the plugin", async () => {
		const { thing, id } = await created();
		await panel(thing, (ref, ctx) => ref.open({ port: 5173, attached: false, replace: false }, ctx));
		const name = boxd.machines.get(id)!.name;
		await as(ann, async (ctx) => {
			const ref = await ctx.get(BoxdMachine.contract, { workspace: k.pi, thing });
			await ref.deleteOnBoxd!({ name }, ctx);
		});
		await panel(thing, async (ref) => assert.equal(ref.preview.value, null));
	});

	it("keeps the preview when the address change may still land at boxd, so a close puts the address back", async () => {
		const { thing, id } = await created();
		boxd.failNext.set("setRoutePort", new BoxdProblem("timedOut", "no answer from boxd within 60 s"));
		await assert.rejects(panel(thing, (ref, ctx) => ref.open({ port: 5173, attached: false, replace: false }, ctx)));
		await panel(thing, async (ref) => assert.equal(ref.preview.value?.port, 5173, "still recorded"));
		// As if boxd applied it after all.
		await boxd.setRoutePort(id, 5173);
		await panel(thing, (ref, ctx) => ref.close(ctx));
		assert.equal(boxd.routes.get(id)?.auto, true, "the address back as it was");
		// A definite refusal leaves nothing recorded, and no gate.
		boxd.failNext.set("setRoutePort", new BoxdProblem("refused", "no"));
		await assert.rejects(panel(thing, (ref, ctx) => ref.open({ port: 5173, attached: false, replace: false }, ctx)));
		await panel(thing, async (ref) => assert.equal(ref.preview.value, null));
		assert.equal(gates.has(id), false);
	});

	it("runs an open and a close of one machine one after the other, never interleaved", async () => {
		const { thing, id } = await created();
		const set = boxd.setRoutePort.bind(boxd);
		// The open's change is slow and the close's quick: interleaved, the open would land last.
		let calls = 0;
		boxd.setRoutePort = async (machine, port) => {
			await new Promise((r) => setTimeout(r, ++calls === 1 ? 200 : 10));
			return set(machine, port);
		};
		const opening = panel(thing, (ref, ctx) => ref.open({ port: 4000, attached: false, replace: false }, ctx));
		await new Promise((r) => setTimeout(r, 20));
		const closing = panel(thing, (ref, ctx) => ref.close(ctx));
		await Promise.all([opening, closing]);
		await panel(thing, async (ref) => assert.equal(ref.preview.value, null, "the close came after the open"));
		assert.equal(boxd.routes.get(id)?.auto, true, "and put the address back");
	});

	it("lets Pi try a removal again when boxd can't be reached to put the address back", async () => {
		const { thing, id } = await created();
		await panel(thing, (ref, ctx) => ref.open({ port: 5173, attached: false, replace: false }, ctx));
		boxd.failNext.set("setRoutePort", new BoxdProblem("unreachable", "connection refused"));
		await assert.rejects(
			server((access) => access.forgetMachine({ thing }, context)),
			/unreachable/,
		);
		assert.equal(boxd.routes.get(id)?.port, GATE_PORT, "not put back yet");
		await server((access) => access.forgetMachine({ thing }, context));
		assert.equal(boxd.routes.get(id)?.auto, true, "the second try put it back");
	});

	it("is for people with Edit on the machine", async () => {
		const { thing } = await created();
		const leo = await k.person("Leo");
		await k.role(k.pi, thing, { kind: "person", person: leo.person }, "viewer");
		await assert.rejects(
			panel(thing, (ref, ctx) => ref.open({ port: 5173, attached: false, replace: false }, ctx), leo),
			/Edit on the machine/,
		);
	});
});

describe("a preview's checks", () => {
	it("reads what listens on a port", () => {
		assert.equal(listeningIn(""), "no");
		assert.equal(listeningIn("LISTEN 0 511 127.0.0.1:5173 0.0.0.0:*"), "loopback");
		assert.equal(listeningIn("LISTEN 0 511 [::1]:5173 [::]:*"), "loopback");
		assert.equal(listeningIn("LISTEN 0 511 *:5173 *:*"), "yes");
		assert.equal(listeningIn("LISTEN 0 511 0.0.0.0:5173 0.0.0.0:*\nLISTEN 0 511 [::1]:5173 [::]:*"), "yes");
	});

	it("lists the ports something listens on, without system and ephemeral ones", () => {
		assert.deepEqual(
			portsIn(
				[
					"LISTEN 0 511 0.0.0.0:5173 0.0.0.0:*",
					"LISTEN 0 511 127.0.0.1:3000 0.0.0.0:*",
					"LISTEN 0 128 0.0.0.0:22 0.0.0.0:*",
					"LISTEN 0 511 127.0.0.1:34281 0.0.0.0:*",
					"LISTEN 0 511 [::]:5173 [::]:*",
				].join("\n"),
			),
			[
				{ port: 3000, loopback: true },
				{ port: 5173, loopback: false },
			],
		);
	});

	it("reads an app's page title", () => {
		assert.equal(titleIn("<html><head><title>  Pour &amp; more </title></head>"), "Pour & more");
		assert.equal(titleIn("<p>no title</p>"), "");
		assert.equal(titleIn(`<title>${"x".repeat(60)}</title>`).length, 40);
	});

	it("knows boxd's browser check from the app", () => {
		assert.equal(challenged({ headers: new Headers({ "x-boxd-proxy": "challenge" }) }), true);
		assert.equal(challenged({ headers: new Headers() }), false);
	});

	it("reads whether an app lets another page frame it", () => {
		assert.equal(framable(new Headers()), true);
		assert.equal(framable(new Headers({ "x-frame-options": "DENY" })), false);
		assert.equal(framable(new Headers({ "x-frame-options": "sameorigin" })), false);
		assert.equal(
			framable(new Headers({ "content-security-policy": "default-src 'self'; frame-ancestors 'self'" })),
			false,
		);
		assert.equal(framable(new Headers({ "content-security-policy": "frame-ancestors *" })), true);
		assert.equal(framable(new Headers({ "content-security-policy": "default-src 'self'" })), true);
	});
});

describe("closing a private preview on a copy kept closed", () => {
	it("fails, keeping the preview, when the gate can't be stopped: its address goes back to the gate's port", async () => {
		const { thing, id } = await created();
		// A copy kept closed: its address points at the gate's port, where nothing answers.
		boxd.routes.set(id, { domain: "copy.nyc.boxd.sh", port: 47830, auto: false, signIn: false });
		sockets[5173] = "LISTEN 0 511 127.0.0.1:5173 0.0.0.0:*";
		await panel(thing, (ref, ctx) => ref.open({ port: 5173, attached: false, replace: false }, ctx));
		const exec = boxd.onExec;
		boxd.onExec = (machine, command) =>
			command.includes("disable --now boxd-pi-gate.service")
				? { exitCode: 1, stdout: "", stderr: "sudo: a password is required" }
				: exec(machine, command);
		await panel(thing, async (ref, ctx) => {
			await assert.rejects(ref.close(ctx));
			assert.notEqual(ref.preview.value, null, "the preview is kept, so the close is tried again");
		});
		assert.ok(gates.get(id)?.active, "the gate still runs, behind the address it guards");
		boxd.onExec = exec;
		await panel(thing, (ref, ctx) => ref.close(ctx));
		assert.equal(gates.get(id), undefined);
	});
});

describe("the ports a machine lists", () => {
	it("leaves out boxd's own service on every machine", () => {
		assert.deepEqual(portsIn("LISTEN 0 4096 *:14500 *:*\nLISTEN 0 511 127.0.0.1:5173 0.0.0.0:*\n"), [
			{ port: 5173, loopback: true },
		]);
	});
});
