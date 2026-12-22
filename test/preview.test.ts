// The live preview on the server against the fake boxd: opening points the main address at the port and closing puts
// back what it reached before; an attached machine only after a person confirmed it; one port at a time; an open link
// only when the opener said so; an app on 127.0.0.1 alone refused with what to do; a removed thing's address put back;
// a machine gone at boxd forgotten; only people with Edit on the machine.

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
import { challenged, framable, listeningIn, portsIn, titleIn } from "../preview.ts";
import { FakeBoxd } from "./fake-boxd.ts";
import { type KindWorld, kindWorld } from "./kind-world.ts";

let k: KindWorld["k"];
let boxd: FakeBoxd;
let ann: PagePerson;
let world: KindWorld;
/** What `ss` prints for each port, as the machine's listening sockets. */
let sockets: Record<number, string>;

beforeEach(async () => {
	boxd = new FakeBoxd();
	sockets = {};
	boxd.onExec = (_id, command) => {
		const port = Number(/sport = :(\d+)/.exec(command)?.[1]);
		return { exitCode: 0, stdout: sockets[port] ?? "", stderr: "" };
	};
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

describe("a preview", () => {
	it("points the main address at the port, and closing puts back what it reached before", async () => {
		const { thing, id } = await created();
		sockets[5173] = "LISTEN 0 511 0.0.0.0:5173 0.0.0.0:*";
		const view = await panel(thing, (ref, ctx) => ref.open({ port: 5173, attached: false, replace: false }, ctx));
		assert.equal(view.port, 5173);
		assert.match(view.url, /^https:\/\/.+\.nyc\.boxd\.sh$/);
		assert.equal(view.signIn, false);
		assert.deepEqual(boxd.routes.get(id), { ...boxd.routes.get(id)!, port: 5173, auto: false });
		await panel(thing, async (ref) => assert.equal(ref.preview.value?.port, 5173));
		await panel(thing, (ref, ctx) => ref.close(ctx));
		assert.equal(boxd.routes.get(id)?.auto, true, "back to finding the port itself");
		await panel(thing, async (ref) => assert.equal(ref.preview.value, null));
	});

	it("puts back a port the address was pinned to, across a switch to another port", async () => {
		const { thing, id } = await created();
		await boxd.setRoutePort(id, 3000);
		await panel(thing, (ref, ctx) => ref.open({ port: 5173, attached: false, replace: false }, ctx));
		await assert.rejects(
			panel(thing, (ref, ctx) => ref.open({ port: 8080, attached: false, replace: false }, ctx)),
			/port 5173 is previewed/,
		);
		await panel(thing, (ref, ctx) => ref.open({ port: 8080, attached: false, replace: true }, ctx));
		assert.equal(boxd.routes.get(id)?.port, 8080);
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
				access.previewOpen(
					{ thing, port: 5173, public: true, by: AGENT, attached: false, replace: false },
					context,
				),
			),
			/attached/,
		);
		assert.equal(boxd.count("setRoutePort"), 0, "nothing changed on their machine");
		await panel(thing, (ref, ctx) => ref.open({ port: 5173, attached: true, replace: false }, ctx));
		assert.equal(boxd.routes.get("att-1")?.port, 5173);
		await panel(thing, (ref, ctx) => ref.close(ctx));
		assert.equal(boxd.routes.get("att-1")?.auto, true);
	});

	it("opens an open link for Pi's port forwards and the agents only when they say so", async () => {
		const { thing, id } = await created();
		const open = (pub: boolean | undefined) =>
			server((access) =>
				access.previewOpen(
					{
						thing,
						port: 5173,
						...(pub === undefined ? {} : { public: pub }),
						by: AGENT,
						attached: false,
						replace: false,
					},
					context,
				),
			);
		await assert.rejects(open(undefined), /open link/);
		await assert.rejects(open(false), /open link/);
		assert.equal(boxd.count("setRoutePort"), 0);
		const view = await open(true);
		assert.deepEqual(view.opened, AGENT);
		assert.equal(boxd.routes.get(id)?.port, 5173);
	});

	it("never changes an address that asks for a boxd sign-in, and says it isn't open", async () => {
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
		assert.equal(view.signIn, true);
		assert.equal(boxd.routes.get(id)?.signIn, true);
	});

	it("refuses an app that listens on 127.0.0.1 alone, with what to do, and opens one not started yet", async () => {
		const { thing, id } = await created();
		sockets[5173] = "LISTEN 0 511 127.0.0.1:5173 0.0.0.0:*\nLISTEN 0 511 [::1]:5173 [::]:*";
		await assert.rejects(
			panel(thing, (ref, ctx) => ref.open({ port: 5173, attached: false, replace: false }, ctx)),
			/127\.0\.0\.1 only/,
		);
		assert.equal(boxd.routes.get(id)?.auto ?? true, true, "the address unchanged");
		await panel(thing, (ref, ctx) => ref.open({ port: 3000, attached: false, replace: false }, ctx));
		assert.equal(boxd.routes.get(id)?.port, 3000);
	});

	it("wakes a hibernated machine before it points its address", async () => {
		const { thing, id } = await created();
		await boxd.hibernate(id);
		await panel(thing, (ref, ctx) => ref.open({ port: 5173, attached: false, replace: false }, ctx));
		assert.equal(boxd.machines.get(id)?.status, "running");
	});

	it("puts the address back when the machine is removed from Pi", async () => {
		const { thing, id } = await created();
		await panel(thing, (ref, ctx) => ref.open({ port: 5173, attached: false, replace: false }, ctx));
		await k.things.remove({ workspace: k.pi, thing }, context);
		const deadline = Date.now() + 5000;
		while (boxd.routes.get(id)?.auto !== true && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
		assert.equal(boxd.routes.get(id)?.auto, true);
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
		// A definite refusal leaves nothing recorded.
		boxd.failNext.set("setRoutePort", new BoxdProblem("refused", "no"));
		await assert.rejects(panel(thing, (ref, ctx) => ref.open({ port: 5173, attached: false, replace: false }, ctx)));
		await panel(thing, async (ref) => assert.equal(ref.preview.value, null));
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
		assert.equal(boxd.routes.get(id)?.port, 5173, "not put back yet");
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
