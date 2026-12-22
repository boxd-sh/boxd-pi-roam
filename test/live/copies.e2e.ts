// Forks, snapshots and machines agents make, against real boxd (`BOXD_PI_ROAM_LIVE=1` and `BOXD_API_KEY`, as
// `live.e2e.ts`). A real Pi Roam server with this plugin creates a machine A with a web server running on it:
// - a person forks A while it hibernates: A stays asleep, the fork runs with A's program, its own name and labels, A's
//   hibernate time, isolated, its address back on the port boxd finds; the fork is deleted through the plugin;
// - a person saves a snapshot of A (it waits until ready) and makes a machine from it; the machine and the snapshot
//   are deleted through the plugin, and a snapshot this Pi didn't save is refused;
// - a session's agent on A, with a scripted model, lists, creates and forks within the connection's limits and is
//   refused past the maximum; ten creates at once pass it by none. Every machine made is deleted through the plugin.
// Each machine and snapshot is printed (`[live] made ...`) for the run's records.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { within } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { type BoxdApi, sdkApi } from "../../boxd-api.ts";
import { BoxdAccount, type BoxdAccountId, BoxdMachine, type BoxdMachineId, BoxdPreviews } from "../../contract.ts";
import { GATE_COOKIE, GATE_PORT, GATE_UNIT } from "../../gate.ts";
import { ids, type LiveWorld, liveWorld, run } from "./live-world.ts";

const KEY = process.env.BOXD_API_KEY;
delete process.env.BOXD_API_KEY;
const ORG = process.env.BOXD_ORG ?? "";
const REGION = process.env.BOXD_REGION ?? "";
const SKIP =
	process.env.BOXD_PI_ROAM_LIVE !== "1"
		? "live tests run only with BOXD_PI_ROAM_LIVE=1"
		: KEY === undefined
			? "BOXD_API_KEY is not set"
			: false;

let w: LiveWorld;
let account: BoxdAccountId;
let boxd: BoxdApi;
let a: BoxdMachineId;
/** Every machine thing this run made, deleted at the end through the plugin when still there. */
const made = new Set<BoxdMachineId>();

async function timed<T>(what: string, fn: () => Promise<T>): Promise<T> {
	const start = performance.now();
	const value = await fn();
	console.log(`[live] ${what}: ${Math.round(performance.now() - start)} ms`);
	return value;
}

function machineRef(thing: BoxdMachineId) {
	return w.asOwner((ctx) => ctx.get(BoxdMachine.contract, { workspace: w.pi, thing }));
}

/** The boxd machine of `thing`, as its Settings show it, printed for the records. */
async function facts(thing: BoxdMachineId) {
	const boxdOf = await w.asOwner(async (ctx) => {
		const ref = await ctx.get(BoxdMachine.contract, { workspace: w.pi, thing });
		return ref.boxd!.value!;
	});
	console.log(`[live] made machine ${boxdOf.id} ${boxdOf.name}`);
	return boxdOf;
}

/** Deletes `thing`'s machine through the plugin's Delete on boxd, and checks boxd no longer has it. */
async function deleteThrough(thing: BoxdMachineId) {
	const { id, name } = await facts(thing);
	await w.asOwner(async (ctx) => {
		const ref = await ctx.get(BoxdMachine.contract, { workspace: w.pi, thing });
		await ref.deleteOnBoxd!({ name }, ctx);
	});
	await assert.rejects(boxd.get(id), /notFound|not found/i);
	made.delete(thing);
	console.log(`[live] deleted machine ${id} ${name}`);
}

/** What the machine's address answers with the key in `link` (traded for the gate's cookie, as the opener does). */
async function withLink(link: string): Promise<{ status: number; body: string }> {
	const origin = new URL(link).origin;
	const key = link.slice(link.indexOf("#") + 1);
	const traded = await fetch(`${origin}/__boxd-pi/open`, { method: "POST", body: key, redirect: "manual" });
	if (traded.status !== 204) return { status: traded.status, body: await traded.text() };
	const answer = await fetch(`${origin}/`, {
		headers: { cookie: `${GATE_COOKIE}=${key}` },
		redirect: "manual",
		signal: AbortSignal.timeout(15_000),
	});
	return { status: answer.status, body: await answer.text() };
}

/** What `link` opens, once it shows `marker` (within 60 s), else the last answer. */
async function linkUntil(link: string, marker: string) {
	let last = { status: 0, body: "" };
	for (let i = 0; i < 60; i++) {
		last = await withLink(link).catch((error) => ({ status: -1, body: String(error) }));
		if (last.body.includes(marker)) return last;
		await new Promise((r) => setTimeout(r, 1000));
	}
	return last;
}

/** What `url` answers now, a few tries apart: its status and body (never a marker of an app it must not show). */
async function answers(url: string): Promise<{ status: number; body: string }[]> {
	const seen: { status: number; body: string }[] = [];
	for (let i = 0; i < 3; i++) {
		const one = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(10_000) })
			.then(async (r) => ({ status: r.status, body: await r.text() }))
			.catch((error) => ({ status: -1, body: String(error) }));
		seen.push(one);
		await new Promise((r) => setTimeout(r, 2000));
	}
	return seen;
}

/** The model runs `code` in code mode, then answers "ok". */
function script(code: string) {
	return [
		fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("ok")]),
	];
}

describe("forks, snapshots and agents' machines, live", { skip: SKIP }, () => {
	before(async () => {
		boxd = sdkApi(KEY!, { org: ORG, region: REGION });
		w = await liveWorld();
		const tested = await w.testKey(KEY!, ORG, REGION);
		assert.equal(tested.result.ok, true);
		account = await w.makeAccount("boxd", { key: tested.handle, org: ORG, region: REGION });
		a = await timed("create A", () =>
			w.makeMachine("A", { kind: "create", account, settings: { size: "1x4", hibernateAfterMinutes: 10 } }),
		);
		made.add(a);
		await w.phaseIs(a, "ready");
		await facts(a);
		const host = await w.reach(a);
		await run(host.env, "mkdir -p /home/boxd/site && echo from-a > /home/boxd/site/index.html");
		await run(
			host.env,
			"cd /home/boxd/site && setsid nohup python3 -m http.server 3000 --bind 0.0.0.0 >/dev/null 2>&1 < /dev/null &",
		);
	});

	after(async () => {
		for (const thing of [...made])
			await deleteThrough(thing).catch((error) => console.log(`[live] left ${thing}: ${error}`));
		await boxd?.close();
		await w?.close();
	});

	it("forks a sleeping machine without waking it", async () => {
		const id = (await facts(a)).id;
		await w.asOwner(async (ctx) =>
			(await ctx.get(BoxdMachine.contract, { workspace: w.pi, thing: a })).hibernate!(ctx),
		);
		for (let i = 0; i < 60 && (await boxd.get(id)).status !== "hibernated"; i++)
			await new Promise((r) => setTimeout(r, 2000));
		const fork = await timed("fork (person) to ready", async () => {
			const answer = await w.asOwner(async (ctx) =>
				(await ctx.get(BoxdMachine.contract, { workspace: w.pi, thing: a })).fork!(
					{ request: `live-${Date.now()}`, attached: false, deleteAfterHours: 2 },
					ctx,
				),
			);
			made.add(answer.machine as BoxdMachineId);
			await w.phaseIs(answer.machine as BoxdMachineId, "ready");
			return answer.machine as BoxdMachineId;
		});
		assert.equal((await boxd.get(id)).status, "hibernated", "A stays asleep");
		const forkFacts = await facts(fork);
		const atBoxd = await boxd.get(forkFacts.id);
		assert.equal(atBoxd.isolated, true);
		assert.equal(atBoxd.labels["pi-roam-thing"], fork);
		assert.equal(atBoxd.labels["pi-roam-agent"], "none");
		assert.equal(atBoxd.hibernateAfter, 600, "A's hibernate time");
		assert.equal((await boxd.route(forkFacts.id)).auto, true);
		const ref = await machineRef(fork);
		console.log(`[live] fork copied: ${JSON.stringify(ref.copiedFrom!.value)}`);
		assert.ok(
			ref.copiedFrom!.value?.listening?.some((one) => one.port === 3000 && !one.loopback),
			"A's server came along",
		);
		const page = await run((await w.reach(fork)).env, "curl -s http://127.0.0.1:3000/");
		assert.match(page.output, /from-a/);
		await deleteThrough(fork);
	});

	it("forks a machine with a private preview: the copy's gate goes, its address shows no app, the source's preview works", async () => {
		const marker = `private-${Date.now().toString(36)}`;
		const host = await w.reach(a);
		await run(
			host.env,
			`mkdir -p /home/boxd/priv && echo "<h1>${marker}</h1>" > /home/boxd/priv/index.html && cd /home/boxd/priv && (setsid nohup python3 -m http.server 5175 --bind 127.0.0.1 >/dev/null 2>&1 < /dev/null &) ; sleep 1`,
		);
		const view = await w.asOwner(async (ctx) =>
			(await ctx.get(BoxdPreviews, { workspace: w.pi, machine: a })).open(
				{ port: 5175, attached: false, replace: false },
				ctx,
			),
		);
		assert.equal(view.private, true);
		const link = await w.asOwner(async (ctx) =>
			(await ctx.get(BoxdPreviews, { workspace: w.pi, machine: a })).link(ctx),
		);
		assert.equal((await linkUntil(link, marker)).status, 200, "the source's private preview opens");
		const source = await facts(a);

		/** A fork of A through the plugin, ready: its thing and boxd facts. */
		const forkA = async () => {
			const answer = await w.asOwner(async (ctx) =>
				(await ctx.get(BoxdMachine.contract, { workspace: w.pi, thing: a })).fork!(
					{ request: `live-gated-${Date.now()}`, attached: false, deleteAfterHours: 2 },
					ctx,
				),
			);
			const thing = answer.machine as BoxdMachineId;
			made.add(thing);
			await w.phaseIs(thing, "ready");
			return { thing, boxdOf: await facts(thing) };
		};

		// A's web server on 0.0.0.0:3000 came along: the fork's address stays on the gate's port, where nothing answers.
		const first = await timed("fork of a privately previewed machine", forkA);
		const gate = await run(
			(await w.reach(first.thing)).env,
			`systemctl is-active ${GATE_UNIT}; test -e /etc/systemd/system/${GATE_UNIT} && echo unit-there || echo unit-gone; ss -ltnH | grep -c ':${GATE_PORT} ' || true`,
		);
		console.log(`[live] fork's gate: ${gate.output.replace(/\s+/g, " ")}`);
		assert.match(gate.output, /inactive|unknown/);
		assert.match(gate.output, /unit-gone/);
		const firstRoute = await boxd.route(first.boxdOf.id);
		console.log(`[live] fork's route: ${firstRoute.auto ? "auto" : firstRoute.port}`);
		assert.deepEqual([firstRoute.auto, firstRoute.port], [false, GATE_PORT]);
		assert.equal((await machineRef(first.thing)).copiedFrom!.value?.closed, true);
		const firstSeen = await answers(`https://${firstRoute.domain}/`);
		console.log(`[live] fork's address: ${JSON.stringify(firstSeen.map((one) => one.status))}`);
		assert.ok(
			firstSeen.every((one) => !one.body.includes(marker) && !one.body.includes("from-a")),
			"no app shows",
		);

		// A machine made from a snapshot of A, taken with the private preview open: the same.
		const snapName = `t-pi-roam-snap-g${Date.now().toString(36)}`;
		console.log(`[live] snapshot ${snapName}`);
		await w.asOwner(async (ctx) => {
			const ref = await ctx.get(BoxdMachine.contract, { workspace: w.pi, thing: a });
			await ref.saveSnapshot!({ name: snapName }, ctx);
			await until(ref.snapshot!, (now) => now?.name === snapName && now.status !== "saving", within("ready", ctx));
		});
		const restored = await timed("machine from a snapshot of the privately previewed machine", async () => {
			const thing = await w.makeMachine("from gated snapshot", {
				kind: "snapshot",
				account,
				snapshot: snapName,
				hibernateAfterMinutes: 10,
				deleteAfterHours: 2,
			});
			made.add(thing);
			await w.phaseIs(thing, "ready");
			return { thing, boxdOf: await facts(thing) };
		});
		const restoredGate = await run(
			(await w.reach(restored.thing)).env,
			`systemctl is-active ${GATE_UNIT}; test -e /etc/systemd/system/${GATE_UNIT} && echo unit-there || echo unit-gone`,
		);
		assert.match(restoredGate.output, /unit-gone/);
		const restoredRoute = await boxd.route(restored.boxdOf.id);
		console.log(`[live] snapshot machine's route: ${restoredRoute.auto ? "auto" : restoredRoute.port}`);
		assert.equal((await machineRef(restored.thing)).copiedFrom!.value?.closed, true);
		const restoredSeen = await answers(`https://${restoredRoute.domain}/`);
		console.log(`[live] snapshot machine's address: ${JSON.stringify(restoredSeen.map((one) => one.status))}`);
		assert.ok(
			restoredSeen.every((one) => !one.body.includes(marker) && !one.body.includes("from-a")),
			"no app shows",
		);
		await deleteThrough(restored.thing);
		await w.asOwner(async (ctx) =>
			(await ctx.get(BoxdAccount.contract, { workspace: w.pi, thing: account })).deleteSnapshot!(
				{ name: snapName },
				ctx,
			),
		);
		console.log(`[live] deleted snapshot ${snapName}`);

		// Without a server where boxd would look, the fork's address goes back to auto and still shows no app.
		await run(host.env, "pkill -f 'http.server 3000' || true");
		const second = await timed("fork with the app on 127.0.0.1 only", forkA);
		const secondRoute = await boxd.route(second.boxdOf.id);
		assert.equal(secondRoute.auto, true);
		assert.equal((await machineRef(second.thing)).copiedFrom!.value?.closed, false);
		const secondSeen = await answers(`https://${secondRoute.domain}/`);
		console.log(`[live] second fork's address: ${JSON.stringify(secondSeen.map((one) => one.status))}`);
		assert.ok(
			secondSeen.every((one) => !one.body.includes(marker)),
			"no app shows",
		);

		// The source's preview still opens with its link, and closes as before.
		assert.equal((await linkUntil(link, marker)).status, 200, "the source's preview still works");
		assert.equal((await boxd.route(source.id)).port, GATE_PORT);
		await w.asOwner(async (ctx) => (await ctx.get(BoxdPreviews, { workspace: w.pi, machine: a })).close(ctx));
		await deleteThrough(first.thing);
		await deleteThrough(second.thing);
		// A's web server again, for what follows.
		await run(
			host.env,
			"cd /home/boxd/site && (setsid nohup python3 -m http.server 3000 --bind 0.0.0.0 >/dev/null 2>&1 < /dev/null &) ; sleep 1",
		);
	});

	it("saves a snapshot, makes a machine from it, and deletes only its own snapshot", async () => {
		const name = `t-pi-roam-snap-${Date.now().toString(36)}`;
		console.log(`[live] snapshot ${name}`);
		await timed("snapshot to ready", () =>
			w.asOwner(async (ctx) => {
				const ref = await ctx.get(BoxdMachine.contract, { workspace: w.pi, thing: a });
				await ref.saveSnapshot!({ name }, ctx);
				await until(ref.snapshot!, (now) => now?.name === name && now.status !== "saving", within("ready", ctx));
				assert.equal(ref.snapshot!.value?.status, "ready");
			}),
		);
		const from = await timed("machine from the snapshot to ready", async () => {
			const thing = await w.makeMachine("from snapshot", {
				kind: "snapshot",
				account,
				snapshot: name,
				hibernateAfterMinutes: 10,
				deleteAfterHours: 2,
			});
			made.add(thing);
			await w.phaseIs(thing, "ready");
			return thing;
		});
		const fromFacts = await facts(from);
		assert.equal((await boxd.get(fromFacts.id)).labels["pi-roam-thing"], from);
		assert.match((await run((await w.reach(from)).env, "cat /home/boxd/site/index.html")).output, /from-a/);
		await deleteThrough(from);
		await w.asOwner(async (ctx) => {
			const ref = await ctx.get(BoxdAccount.contract, { workspace: w.pi, thing: account });
			const listed = await ref.snapshots!(ctx);
			assert.ok(listed.some((one) => one.name === name && one.mine));
			const other = listed.find((one) => !one.mine);
			if (other !== undefined)
				await assert.rejects(ref.deleteSnapshot!({ name: other.name }, ctx), /not saved by this Pi/);
			await ref.deleteSnapshot!({ name }, ctx);
		});
		await assert.rejects(boxd.snapshot(name), /notFound|not found/i);
		console.log(`[live] deleted snapshot ${name}`);
	});

	it("lets agents make machines within the connection's limits, ten at once too", async () => {
		await w.asOwner(async (ctx) =>
			(await ctx.get(BoxdAccount.contract, { workspace: w.pi, thing: account })).setAgents!(
				{ on: true, max: 2, size: "1x4", deleteAfterHours: 2, maxSnapshots: 1 },
				ctx,
			),
		);
		const h = await w.session(a, ids.folder("/home/boxd"));
		h.respond([
			...script("return await tools.boxd__machines__machine__list({})"),
			...script("return await tools.boxd__machines__machine__create({ size: '1x4' })"),
			...script("return await tools.boxd__machines__machine__fork({})"),
			...script("return await tools.boxd__machines__machine__create({})"),
		]);
		for (const step of ["list", "create", "fork", "over"]) {
			const settled = await timed(`agent ${step}`, () => h.ask(step, context));
			assert.equal(settled.status, "done", JSON.stringify(settled));
		}
		const results = h.results().filter((one) => one.tool === "codemode");
		console.log(`[live] agent results: ${JSON.stringify(results.map((r) => [r.isError, r.text.slice(0, 300)]))}`);
		const thingsIn = (text: string) =>
			[...text.matchAll(/"machine":\s*"([^"]+)"/g)].map((m) => m[1] as BoxdMachineId);
		const agentMade = [...thingsIn(results[1]!.text), ...thingsIn(results[2]!.text)];
		for (const thing of agentMade) made.add(thing);
		assert.equal(new Set(agentMade).size, 2, "a create and a fork");
		assert.match(results[3]!.text, /made the most machines this connection allows|maximum/);
		for (const thing of agentMade) {
			const ref = await machineRef(thing);
			assert.equal(ref.madeBy!.value?.kind, "agent");
			const atBoxd = await boxd.get((await facts(thing)).id);
			assert.equal(atBoxd.isolated, true);
			assert.equal(atBoxd.labels["pi-roam-agent"], account);
			assert.ok(atBoxd.hibernateAfter > 0, "agents' machines hibernate");
		}
		for (const thing of agentMade) await deleteThrough(thing);
		// Ten at once in one script: no more than the maximum.
		h.respond(
			script(
				"const all = await Promise.allSettled(Array.from({ length: 10 }, () => tools.boxd__machines__machine__create({}))); return all.map((r) => r.status === 'fulfilled' ? r.value : String(r.reason).slice(0, 120));",
			),
		);
		const settled = await timed("agent: ten creates at once", () => h.ask("ten", context));
		assert.equal(settled.status, "done");
		const ten = h.results().at(-1)!.text;
		console.log(`[live] ten at once: ${ten.slice(0, 1500)}`);
		const tenMade = [...new Set(thingsIn(ten))];
		for (const thing of tenMade) made.add(thing);
		assert.equal(tenMade.length, 2, "two made: the maximum");
		for (const thing of tenMade) await deleteThrough(thing);
	});
});
