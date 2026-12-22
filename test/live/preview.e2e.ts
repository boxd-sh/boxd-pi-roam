// The live preview against real boxd (`BOXD_PI_ROAM_LIVE=1` and `BOXD_API_KEY`, as `live.e2e.ts`): a real Pi Roam server
// with this plugin creates a machine, and an app there listening on 127.0.0.1 alone is refused with what to do; the
// same app on 0.0.0.0 is opened in the Preview panel's way and answers at the machine's main address over the internet;
// Pi's port forwards and the agents' tools get an open link only when they say so; the preview outlives a server
// restart; a fork of the previewed machine (made here, deleted here) is no preview of Pi's; closing puts the address
// back as it was. With `BOXD_PI_ROAM_ATTACH`, an attached machine opens only after a person confirmed it, and its
// address, pinned to a port first, is pinned back on close. The created machine is deleted through the plugin.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { Boxd } from "@boxd-sh/sdk";
import { BACKGROUND_CONTEXT as context, until, uuidv7 } from "@earendil-works/pi-roam/v1";
import { within } from "@earendil-works/pi-roam/v1/testing";
import { BoxdAccess } from "../../access.ts";
import { type BoxdApi, sdkApi } from "../../boxd-api.ts";
import { type BoxdAccountId, BoxdMachine, type BoxdMachineId, BoxdPreviews } from "../../contract.ts";
import { type LiveWorld, liveWorld, run } from "./live-world.ts";

const KEY = process.env.BOXD_API_KEY;
delete process.env.BOXD_API_KEY;
const ORG = process.env.BOXD_ORG ?? "";
const REGION = process.env.BOXD_REGION ?? "";
const ATTACH = process.env.BOXD_PI_ROAM_ATTACH;
const SKIP =
	process.env.BOXD_PI_ROAM_LIVE !== "1"
		? "live tests run only with BOXD_PI_ROAM_LIVE=1"
		: KEY === undefined
			? "BOXD_API_KEY is not set"
			: false;

let w: LiveWorld;
let account: BoxdAccountId;
/** boxd for reading routes and making the fork this test deletes again (the key stays in this process). */
let api: BoxdApi;
let raw: Boxd;

/** A step's time, printed for the record. */
async function timed<T>(what: string, fn: () => Promise<T>): Promise<T> {
	const start = performance.now();
	const value = await fn();
	console.log(`[live] ${what}: ${Math.round(performance.now() - start)} ms`);
	return value;
}

/** The Preview panel's remote on `box`, as the owner. */
function previews<T>(box: BoxdMachineId, fn: (ref: Awaited<ReturnType<typeof previewsOf>>) => Promise<T>) {
	return w.asOwner(async (ctx) => fn(await previewsOf(ctx, box)));
}
function previewsOf(ctx: Parameters<Parameters<LiveWorld["asOwner"]>[0]>[0], box: BoxdMachineId) {
	return ctx.get(BoxdPreviews, { workspace: w.pi, machine: box });
}

/** A route's setting: found by boxd (whose port is then boxd's own choice), or pinned to a port; and its sign-in. */
function setting(route: Awaited<ReturnType<BoxdApi["route"]>>) {
	return { domain: route.domain, port: route.auto ? "auto" : route.port, signIn: route.signIn };
}

/** What `url` answers within 60 s, once it answers with `marker` (or the last answer). */
async function fetchUntil(url: string, marker: string): Promise<{ status: number; body: string }> {
	let last = { status: 0, body: "" };
	for (let i = 0; i < 60; i++) {
		try {
			const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(10_000) });
			last = { status: response.status, body: await response.text() };
			if (last.body.includes(marker)) return last;
		} catch (error) {
			last = { status: -1, body: String(error) };
		}
		await new Promise((r) => setTimeout(r, 1000));
	}
	return last;
}

/** Starts a static server of a page holding `marker` on `port`, bound to `bind`, on `box`; stops the last one first. */
async function serve(box: BoxdMachineId, port: number, bind: string, marker: string) {
	const host = await w.reach(box);
	const script = [
		`if [ -f /tmp/site-${port}.pid ]; then kill "$(cat /tmp/site-${port}.pid)" 2>/dev/null; sleep 0.5; fi`,
		`mkdir -p ~/site && echo "<h1>${marker}</h1>" > ~/site/index.html`,
		`cd ~/site && setsid nohup python3 -m http.server ${port} --bind ${bind} > /tmp/site.log 2>&1 < /dev/null &`,
		`echo $! > /tmp/site-${port}.pid`,
		"sleep 1",
	].join("\n");
	const ran = await run(host.env, script);
	assert.equal(ran.code, 0, ran.output);
}

describe("the live preview, live", { skip: SKIP }, () => {
	const made: { box: BoxdMachineId; name: string }[] = [];
	const forks: string[] = [];
	before(async () => {
		w = await liveWorld();
		const draft = await w.asOwner(async (ctx) => {
			const { BoxdDraft } = await import("../../contract.ts");
			const d = await ctx.get(BoxdDraft, { workspace: w.pi, account: "" });
			const handle = await d.stageKey({ key: KEY! }, ctx);
			return { handle, result: await d.test({ key: handle, org: ORG, region: REGION }, ctx) };
		});
		assert.equal(draft.result.ok, true);
		account = await w.makeAccount("boxd", { key: draft.handle, org: ORG, region: REGION });
		api = sdkApi(KEY!, { org: ORG, region: REGION });
		raw = new Boxd({ apiKey: KEY!, ...(REGION === "" ? {} : { region: REGION }) });
	});
	after(async () => {
		try {
			for (const id of forks) await raw.machines.delete(id).catch(() => undefined);
			for (const { box, name } of made)
				await w.asOwner(async (ctx) => {
					const ref = await ctx.get(BoxdMachine.contract, { workspace: w.pi, thing: box });
					await ref.deleteOnBoxd!({ name }, ctx);
				});
		} finally {
			await api?.close();
			await raw?.close();
			await w?.close();
		}
	});

	it("previews an app at the machine's main address, and puts the address back on close", async () => {
		const box = await timed("create", async () => {
			const thing = await w.makeMachine("Preview box", {
				kind: "create",
				account,
				settings: { size: "1x4", hibernateAfterMinutes: 30 },
			});
			await w.phaseIs(thing, "ready");
			return thing;
		});
		const facts = await w.asOwner(async (ctx) => {
			const ref = await ctx.get(BoxdMachine.contract, { workspace: w.pi, thing: box });
			return (await until(ref.boxd!, (now) => now !== null, within("the facts", ctx)))!;
		});
		made.push({ box, name: facts.name });
		console.log(`[live] created machine ${facts.id} ${facts.name}`);
		const before = await api.route(facts.id);
		console.log(
			`[live] route before: port ${before.port} ${before.auto ? "auto" : "pinned"} sign-in ${before.signIn}`,
		);
		const marker = `preview-${uuidv7()}`;

		// An app on 127.0.0.1 alone: refused, with what to do; the address unchanged.
		await serve(box, 5175, "127.0.0.1", marker);
		await assert.rejects(
			previews(box, (ref) => w.asOwner((ctx) => ref.open({ port: 5175, attached: false, replace: false }, ctx))),
			/127\.0\.0\.1 only/,
		);
		assert.deepEqual(setting(await api.route(facts.id)), setting(before), "the address's setting unchanged");

		// The same app on 0.0.0.0: opened, and it answers at the address.
		await serve(box, 5173, "0.0.0.0", marker);
		const view = await timed("open the preview", () =>
			previews(box, (ref) => w.asOwner((ctx) => ref.open({ port: 5173, attached: false, replace: false }, ctx))),
		);
		assert.equal(view.url, `https://${before.domain}`);
		assert.equal(view.signIn, false);
		const route = await api.route(facts.id);
		assert.deepEqual([route.port, route.auto], [5173, false]);
		const answer = await timed("first answer at the address", () => fetchUntil(view.url, marker));
		assert.equal(answer.status, 200, answer.body.slice(0, 300));
		const check = await previews(box, (ref) => w.asOwner((ctx) => ref.check(ctx)));
		console.log(`[live] check: ${JSON.stringify(check)}`);
		assert.equal(check.listening, "yes");
		assert.equal(check.answer?.status, 200);
		assert.equal(check.answer?.framable, true);

		// Pi's port forwards and the agents' tools: an open link only when they say so.
		const agent = { kind: "agent", session: "s-live", conversation: "c-live" } as const;
		await assert.rejects(
			w.t.host.root(
				async (ctx) =>
					(await ctx.get(BoxdAccess, {})).previewOpen(
						{ thing: box, port: 5173, by: agent, attached: false, replace: false },
						ctx,
					),
				context,
			),
			/open link/,
		);

		// A server restart: the preview is still Pi's, and still answers.
		await timed("server restart", () => w.restart());
		const kept = await previews(box, async (ref) => ref.preview.value);
		assert.equal(kept?.port, 5173);
		assert.equal((await fetchUntil(view.url, marker)).status, 200);

		// A fork of the previewed machine: its own address, no preview of Pi's (it isn't in Pi).
		const fork = await timed("fork the previewed machine", () =>
			raw.machines.fork(facts.id, { name: `${facts.name}-f` }),
		);
		forks.push(fork.id);
		const forkRoute = await api.route(fork.id);
		console.log(
			`[live] fork's route: port ${forkRoute.port} ${forkRoute.auto ? "auto" : "pinned"} ${forkRoute.domain}`,
		);
		assert.notEqual(forkRoute.domain, before.domain);
		await raw.machines.delete(fork.id);
		forks.splice(forks.indexOf(fork.id), 1);
		console.log(`[live] deleted fork ${fork.id}`);

		// Close: the address back as it was before.
		await timed("close the preview", () => previews(box, (ref) => w.asOwner((ctx) => ref.close(ctx))));
		assert.deepEqual(setting(await api.route(facts.id)), setting(before));
		assert.equal(await previews(box, async (ref) => ref.preview.value), null);
	});

	it("opens an attached machine's preview only once a person confirmed it, and pins its address back", async (t) => {
		if (ATTACH === undefined) return t.skip("BOXD_PI_ROAM_ATTACH names no machine");
		const box = await w.makeMachine("Their box", { kind: "attach", account, machine: ATTACH });
		await w.phaseIs(box, "ready");
		const before = await api.route(ATTACH);
		// Pinned to a port first, as somebody's machine may be.
		await api.setRoutePort(ATTACH, 8000);
		const pinned = await api.route(ATTACH);
		try {
			const marker = `attached-${uuidv7()}`;
			await serve(box, 5174, "0.0.0.0", marker);
			await assert.rejects(
				previews(box, (ref) => w.asOwner((ctx) => ref.open({ port: 5174, attached: false, replace: false }, ctx))),
				/was attached/,
			);
			assert.deepEqual(await api.route(ATTACH), pinned, "nothing changed before the person said yes");
			const view = await previews(box, (ref) =>
				w.asOwner((ctx) => ref.open({ port: 5174, attached: true, replace: false }, ctx)),
			);
			assert.equal((await fetchUntil(view.url, marker)).status, 200);
			await previews(box, (ref) => w.asOwner((ctx) => ref.close(ctx)));
			assert.deepEqual(await api.route(ATTACH), pinned, "pinned back to the port it had");
			await run((await w.reach(box)).env, 'kill "$(cat /tmp/site-5174.pid)" 2>/dev/null || true');
		} finally {
			await api.setRoutePort(ATTACH, before.auto ? "auto" : before.port);
		}
	});
});
