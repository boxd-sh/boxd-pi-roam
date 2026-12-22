// The live preview against real boxd (`BOXD_PI_ROAM_LIVE=1` and `BOXD_API_KEY`, as `live.e2e.ts`): a real Pi Roam server
// with this plugin creates a machine and opens a preview the Preview panel's way. It is private: the machine's address
// answers only with the private link's key (traded for the gate's cookie, as a browser does), for an app on 127.0.0.1;
// New link ends the old key; the gate outlives a hibernation, a reboot and a server restart (a new key then); a fork of
// the machine (made here, deleted here) refuses the old key; a named address of the machine is not behind the gate; an
// agent's `public` only asks the person, who makes it public (an open link, refused for 127.0.0.1) and private again;
// closing puts the address back and removes the gate. With `BOXD_PI_ROAM_ATTACH`, an attached machine opens only after a
// person confirmed it, and its address, pinned to a port first, is pinned back on close. The created machine is deleted
// through the plugin.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { Boxd } from "@boxd-sh/sdk";
import { BACKGROUND_CONTEXT as context, until, uuidv7 } from "@earendil-works/pi-roam/v1";
import { within } from "@earendil-works/pi-roam/v1/testing";
import { BoxdAccess } from "../../access.ts";
import { type BoxdApi, sdkApi } from "../../boxd-api.ts";
import { type BoxdAccountId, BoxdMachine, type BoxdMachineId, BoxdPreviews } from "../../contract.ts";
import { GATE_COOKIE, GATE_PORT, GATE_UNIT } from "../../gate.ts";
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

/** What the machine's address answers with the key in `link` (traded for the gate's cookie, as the opener does). */
async function withLink(link: string, path = "/"): Promise<{ status: number; body: string; cookie: string }> {
	const origin = new URL(link).origin;
	const key = link.slice(link.indexOf("#") + 1);
	const traded = await fetch(`${origin}/__boxd-pi/open`, { method: "POST", body: key, redirect: "manual" });
	const cookie = traded.headers.get("set-cookie") ?? "";
	if (traded.status !== 204) return { status: traded.status, body: await traded.text(), cookie };
	const answer = await fetch(`${origin}${path}`, {
		headers: { cookie: `${GATE_COOKIE}=${key}` },
		redirect: "manual",
		signal: AbortSignal.timeout(15_000),
	});
	return { status: answer.status, body: await answer.text(), cookie };
}

/** What the gate answers with `link`'s key, until it lets it through with `marker` (within 60 s). */
async function linkUntil(link: string, marker: string): Promise<{ status: number; body: string; cookie: string }> {
	let last = { status: 0, body: "", cookie: "" };
	for (let i = 0; i < 60; i++) {
		last = await withLink(link).catch((error) => ({ status: -1, body: String(error), cookie: "" }));
		if (last.body.includes(marker)) return last;
		await new Promise((r) => setTimeout(r, 1000));
	}
	return last;
}

/** Starts a static server of a page holding `marker` on `port`, bound to `bind`, on `box`; stops the last one first. */
async function serve(box: BoxdMachineId, port: number, bind: string, marker: string) {
	const host = await w.reach(box);
	const script = [
		`if [ -f /tmp/site-${port}.pid ]; then p="$(cat /tmp/site-${port}.pid)"; kill "$p" 2>/dev/null; for i in 1 2 3 4 5 6 7 8 9 10; do kill -0 "$p" 2>/dev/null || break; sleep 0.3; done; fi`,
		`mkdir -p ~/site && echo "<h1>${marker}</h1>" > ~/site/index.html`,
		"cd ~/site",
		// Not after `&&`: `$!` is then the server itself, not a shell around it.
		`setsid nohup python3 -m http.server ${port} --bind ${bind} > /tmp/site.log 2>&1 < /dev/null &`,
		`echo $! > /tmp/site-${port}.pid`,
		`for i in 1 2 3 4 5 6 7 8 9 10; do ss -ltnH 'sport = :${port}' | grep -q '${bind === "0.0.0.0" ? "0.0.0.0" : "127.0.0.1"}:${port}' && exit 0; sleep 0.3; done; cat /tmp/site.log; exit 1`,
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

	it("opens a private preview behind the gate, and puts the address back on close", async () => {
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
		const host = await w.reach(box);
		const tools = await run(host.env, "command -v node python3; node -v; hostname");
		console.log(`[live] on the machine: ${tools.output.replace(/\s+/g, " ")}`);
		const before = await api.route(facts.id);
		console.log(
			`[live] route before: port ${before.port} ${before.auto ? "auto" : "pinned"} sign-in ${before.signIn}`,
		);
		const marker = `preview-${uuidv7()}`;

		// An app on 127.0.0.1 alone: the gate reaches it.
		await serve(box, 5175, "127.0.0.1", marker);
		const view = await timed("open the private preview", () =>
			previews(box, (ref) => w.asOwner((ctx) => ref.open({ port: 5175, attached: false, replace: false }, ctx))),
		);
		assert.equal(view.url, `https://${before.domain}`);
		assert.deepEqual([view.private, view.signIn], [true, false]);
		const route = await api.route(facts.id);
		assert.deepEqual([route.port, route.auto], [GATE_PORT, false]);
		const unit = await run(host.env, `systemctl is-active ${GATE_UNIT}; systemctl is-enabled ${GATE_UNIT}`);
		assert.match(unit.output, /^active\s+enabled/);
		const none = await fetchUntil(view.url, "This preview is private");
		assert.equal(none.status, 401, "no key: the gate's page, not the app");
		assert.ok(!none.body.includes(marker));
		const link = await previews(box, (ref) => w.asOwner((ctx) => ref.link(ctx)));
		const opened = await timed("first answer through the private link", () => linkUntil(link, marker));
		assert.equal(opened.status, 200, opened.body.slice(0, 300));
		assert.match(opened.cookie, /^__Host-boxd-pi=[^;]+; Path=\/; Secure; HttpOnly; SameSite=None; Partitioned$/);
		const ps = await run(
			host.env,
			"ps -eo args; cat ~/.local/share/pi/boxd-gate/config.json; stat -c %a ~/.local/share/pi/boxd-gate/config.json",
		);
		assert.ok(!ps.output.includes(link.slice(link.indexOf("#") + 1)), "the key is in no process and no file");
		assert.match(ps.output, /^600$/m);
		const check = await previews(box, (ref) => w.asOwner((ctx) => ref.check(ctx)));
		console.log(`[live] check: ${JSON.stringify(check)}`);
		assert.equal(check.listening, "loopback");
		assert.equal(check.answer?.status, 200);

		// New link: the old key opens nothing.
		const renewed = await previews(box, (ref) => w.asOwner((ctx) => ref.newLink(ctx)));
		assert.notEqual(renewed, link);
		assert.equal((await withLink(link)).status, 403);
		assert.equal((await linkUntil(renewed, marker)).status, 200);

		// A named address of the machine is not behind the gate: it reaches its port as before.
		await serve(box, 5176, "0.0.0.0", `${marker}-named`);
		await raw.machines.proxies.create(facts.id, "api", 5176);
		const named = `https://api.${before.domain}`;
		const reached = await timed("a named address", () => fetchUntil(named, `${marker}-named`));
		console.log(`[live] named address answered ${reached.status} without a key`);
		await raw.machines.proxies.delete(facts.id, "api");

		// An agent's public only asks the person.
		const agent = { kind: "agent", session: "s-live", conversation: "c-live" } as const;
		const asked = await w.t.host.root(
			async (ctx) =>
				(await ctx.get(BoxdAccess, {})).previewOpen(
					{ thing: box, port: 5175, public: true, by: agent, attached: false, replace: false },
					ctx,
				),
			context,
		);
		assert.deepEqual([asked.private, asked.askPublic], [true, true]);
		assert.equal((await api.route(facts.id)).port, GATE_PORT);
		// Public is refused for an app on 127.0.0.1, then works for one on 0.0.0.0.
		await assert.rejects(
			previews(box, (ref) => w.asOwner((ctx) => ref.setPublic({ public: true }, ctx))),
			/127\.0\.0\.1 only/,
		);
		await serve(box, 5175, "0.0.0.0", marker);
		const open = await previews(box, (ref) => w.asOwner((ctx) => ref.setPublic({ public: true }, ctx)));
		assert.deepEqual([open.private, open.askPublic], [false, false]);
		assert.equal((await fetchUntil(view.url, marker)).status, 200, "an open link");
		assert.match((await run(host.env, `systemctl is-active ${GATE_UNIT} || true`)).output, /inactive|unknown/);
		await previews(box, (ref) => w.asOwner((ctx) => ref.setPublic({ public: false }, ctx)));
		assert.equal((await fetchUntil(view.url, "This preview is private")).status, 401, "private again");
		const again = await previews(box, (ref) => w.asOwner((ctx) => ref.link(ctx)));
		assert.equal((await linkUntil(again, marker)).status, 200);

		// A server restart: still private; the key was in memory only, so a new one, and the old opens nothing.
		await timed("server restart", () => w.restart());
		assert.equal((await previews(box, async (ref) => ref.preview.value))?.private, true);
		const restarted = await previews(box, (ref) => w.asOwner((ctx) => ref.link(ctx)));
		assert.notEqual(restarted, again);
		assert.equal((await withLink(again)).status, 403);
		assert.equal((await linkUntil(restarted, marker)).status, 200);

		// Hibernation: the gate runs on with the machine's memory.
		await timed("hibernate", () => api.hibernate(facts.id));
		await previews(box, (ref) => w.asOwner((ctx) => ref.wake(ctx)));
		assert.equal((await linkUntil(restarted, marker)).status, 200, "after a hibernation");

		// A reboot: systemd starts the gate again; the panel's check finds it in place.
		const boot = async () => (await api.exec(facts.id, "cat /proc/sys/kernel/random/boot_id", 30_000)).stdout.trim();
		const booted = await boot();
		await timed("reboot", async () => {
			await raw.machines.reboot(facts.id);
			// Ready again only once it booted anew: boxd may say it runs before the reboot happened.
			for (let i = 0; i < 90; i++) {
				const now = await boot().catch(() => booted);
				if (now !== booted && now !== "") break;
				await new Promise((r) => setTimeout(r, 2000));
			}
			await api.waitUntilReady(facts.id, 180_000);
		});
		assert.notEqual(await boot(), booted, "rebooted");
		await serve(box, 5175, "0.0.0.0", marker);
		const rebooted = await previews(box, (ref) => w.asOwner((ctx) => ref.check(ctx)));
		if (rebooted.answer?.status !== 200) {
			const why = await api.exec(
				facts.id,
				`systemctl status ${GATE_UNIT} --no-pager -l 2>&1 | tail -15; ss -ltnH; curl -s -o /dev/null -w 'local %{http_code}\\n' -H 'Host: ${before.domain}' http://127.0.0.1:${GATE_PORT}/; uptime`,
				60_000,
			);
			console.log(`[live] after the reboot: ${why.stdout}${why.stderr}`);
			const route = await api.route(facts.id);
			console.log(`[live] route after the reboot: ${JSON.stringify(route)}`);
		}
		assert.equal(rebooted.answer?.status, 200, JSON.stringify(rebooted));
		assert.equal((await linkUntil(restarted, marker)).status, 200, "after a reboot");

		// A fork carries the running gate, the same settings and the app: its address refuses the old key.
		const fork = await timed("fork the previewed machine", () =>
			raw.machines.fork(facts.id, { name: `${facts.name}-f` }),
		);
		forks.push(fork.id);
		const forkRoute = await api.route(fork.id);
		console.log(
			`[live] fork's route: port ${forkRoute.port} ${forkRoute.auto ? "auto" : "pinned"} ${forkRoute.domain}`,
		);
		assert.notEqual(forkRoute.domain, before.domain);
		const forkLink = restarted.replace(before.domain, forkRoute.domain);
		let copy = { status: 0, body: "" } as { status: number; body: string };
		for (let i = 0; i < 30 && (copy.status <= 0 || copy.status >= 500); i++) {
			copy = await withLink(forkLink).catch((error) => ({ status: -1, body: String(error) }));
			if (copy.status <= 0 || copy.status >= 500) await new Promise((r) => setTimeout(r, 1000));
		}
		console.log(`[live] the fork's address with the source's key: ${copy.status}`);
		assert.ok(!copy.body.includes(marker) && copy.status !== 200 && copy.status !== 204, `${copy.status}`);
		await raw.machines.delete(fork.id);
		forks.splice(forks.indexOf(fork.id), 1);
		console.log(`[live] deleted fork ${fork.id}`);
		assert.equal((await linkUntil(restarted, marker)).status, 200, "the source still opens");

		// Close: the address back as it was before, the gate gone.
		await timed("close the preview", () => previews(box, (ref) => w.asOwner((ctx) => ref.close(ctx))));
		assert.deepEqual(setting(await api.route(facts.id)), setting(before));
		assert.equal(await previews(box, async (ref) => ref.preview.value), null);
		// A command of its own: the connection from before the reboot is gone.
		const gone = await api.exec(
			facts.id,
			`systemctl is-active ${GATE_UNIT} || true; ls /etc/systemd/system/${GATE_UNIT} ~/.local/share/pi/boxd-gate 2>&1 || true`,
			60_000,
		);
		assert.match(gone.stdout, /inactive|unknown/);
		assert.match(gone.stdout, /No such file/);
		assert.notEqual((await withLink(restarted)).status, 204, "the key opens nothing");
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
			await previews(box, (ref) =>
				w.asOwner((ctx) => ref.open({ port: 5174, attached: true, replace: false }, ctx)),
			);
			const link = await previews(box, (ref) => w.asOwner((ctx) => ref.link(ctx)));
			assert.equal((await linkUntil(link, marker)).status, 200);
			await previews(box, (ref) => w.asOwner((ctx) => ref.close(ctx)));
			assert.deepEqual(await api.route(ATTACH), pinned, "pinned back to the port it had");
			await run((await w.reach(box)).env, 'kill "$(cat /tmp/site-5174.pid)" 2>/dev/null || true');
		} finally {
			await api.setRoutePort(ATTACH, before.auto ? "auto" : before.port);
		}
	});
});
