// Live, against real boxd: runs only with `BOXD_PI_ROAM_LIVE=1` and `BOXD_API_KEY` set (and `BOXD_ORG`, `BOXD_REGION` for where). A real Pi
// Roam server with this plugin: the owner tests the key and adds a connection, creates a machine (isolated, labelled,
// found by its label), reaches it as Files does (commands, files, the folder listing, a terminal, an HTTP request
// from the machine), and a session's agent works there with a scripted model (bash, read, write, edit). The machine
// is hibernated and the session goes on (it wakes), the server restarts and the session goes on, and a second
// machine (attached when `BOXD_PI_ROAM_ATTACH` names one) works beside it. At the end the test deletes the machine it
// created, through the plugin's own Delete on boxd, and checks it is gone; an attached machine is never deleted.
// Created machines get the name prefix and labels of `BOXD_PI_ROAM_MACHINE_PREFIX` and `BOXD_PI_ROAM_LABELS`.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	idOf,
	sessionOf,
	ThingsList,
	until,
	uuidv7,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { callAnswer, testModelProvider, within } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { sdkApi } from "../../boxd-api.ts";
import { type BoxdAccountId, BoxdMachine, type BoxdMachineId } from "../../contract.ts";
import { ids, type LiveWorld, liveWorld, run } from "./live-world.ts";
import { filesHolding, occurrences } from "./memory.ts";

// Read once and taken out of the environment: the server and its workers must get the key only through the vault.
const KEY = process.env.BOXD_API_KEY;
delete process.env.BOXD_API_KEY;
const ORG = process.env.BOXD_ORG ?? "";
const REGION = process.env.BOXD_REGION ?? "";
const ATTACH = process.env.BOXD_PI_ROAM_ATTACH;
// Live tests create billed machines at boxd: they run only when asked for, never in a plain `npm test`.
const SKIP =
	process.env.BOXD_PI_ROAM_LIVE !== "1"
		? "live tests run only with BOXD_PI_ROAM_LIVE=1"
		: KEY === undefined
			? "BOXD_API_KEY is not set"
			: false;

/** A step's time, printed for the record. */
async function timed<T>(what: string, fn: () => Promise<T>): Promise<T> {
	const start = performance.now();
	const value = await fn();
	console.log(`[live] ${what}: ${Math.round(performance.now() - start)} ms`);
	return value;
}

/** Polls `done` (what no watchable shows: a terminal's output) for up to 30 s. */
async function eventually(done: () => boolean): Promise<void> {
	for (let i = 0; i < 300 && !done(); i++) await new Promise((r) => setTimeout(r, 100));
}

/** The model calls `tool` with `args`, then answers "ok". */
function calls(tool: string, args: Parameters<typeof fauxToolCall>[1]) {
	return [
		fauxAssistantMessage([fauxToolCall(tool, args)], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("ok")]),
	];
}

let w: LiveWorld;
/** The key's test, and the connection every case uses. */
let tested: Awaited<ReturnType<LiveWorld["testKey"]>>;
let account: BoxdAccountId;
/** The machines this run created, until each is deleted. */
const created: { box: BoxdMachineId; name: string }[] = [];

describe("boxd machines, live", { skip: SKIP }, () => {
	before(async () => {
		w = await liveWorld();
		tested = await timed("test the key", () => w.testKey(KEY!, ORG, REGION));
		assert.equal(tested.result.ok, true, JSON.stringify(tested.result));
		account = await timed("make the connection", () =>
			w.makeAccount("boxd", { key: tested.handle, org: ORG, region: REGION }),
		);
	});
	after(async () => {
		try {
			// What a failed case left: deleted through the plugin's own delete, by its thing (by id, label checked).
			for (const { box, name } of created) {
				await deleteOnBoxd(box, name).catch((error: unknown) =>
					console.log(`[live] could not delete ${name}: ${(error as Error).message}`),
				);
			}
		} finally {
			await w?.close();
		}
	});

	it("adds a connection, creates a machine, works there across a hibernation and a restart, and deletes it", async () => {
		assert.deepEqual(
			tested.result.steps.map((step) => [step.step, step.ok]),
			[
				["key", true],
				["org", true],
				["machines", true],
			],
		);
		const box = await timed("make the machine thing", () =>
			w.makeMachine("Build box", {
				kind: "create",
				account,
				settings: { size: "1x4", hibernateAfterMinutes: 10 },
			}),
		);
		await timed("create at boxd (made)", () => w.phaseIs(box, "ready"));
		const facts = await w.asOwner(async (ctx) => {
			const ref = await ctx.get(BoxdMachine.contract, { workspace: w.pi, thing: box });
			return until(ref.boxd!, (now) => now !== null, within("the facts", ctx));
		});
		console.log(`[live] created machine ${facts!.id} ${facts!.name}`);
		created.push({ box, name: facts!.name });

		// Checked at boxd directly: isolated, labelled for this thing.
		const api = sdkApi(KEY!, { org: ORG, region: REGION });
		try {
			const atBoxd = await api.get(facts!.id);
			assert.equal(atBoxd.isolated, true, "created isolated");
			assert.equal(atBoxd.labels["pi-roam-thing"], box, "labelled with its thing");
			assert.equal(atBoxd.hibernateAfter, 600, "auto-hibernate as set");

			// Files' way: the server's kept connection.
			const host = await timed("first reach (connect, daemon put there)", () => w.reach(box));
			assert.equal(host.platform, "posix");
			assert.equal(host.home, "/home/boxd");
			const uname = await run(host.env, "uname -sm; id -un");
			assert.match(uname.output, /^Linux x86_64\nboxd\n$/);
			const text = "π on boxd\n";
			const written = await host.env.writeFile("/home/boxd/pi-roam-live/note.txt", text, context);
			assert.ok(written.ok);
			const read = await host.env.readTextFile("/home/boxd/pi-roam-live/note.txt", context);
			assert.ok(read.ok && read.value === text);
			const listing = await host.env.listFiles!("/home/boxd/pi-roam-live", undefined, context);
			assert.ok(listing.ok && listing.value.entries.some((entry) => entry.path === "note.txt"), "the Files listing");

			// An HTTP request from the machine: a server on its own loopback.
			await run(
				host.env,
				"cd /home/boxd/pi-roam-live && (nohup python3 -m http.server 8765 --bind 127.0.0.1 >/dev/null 2>&1 &) && sleep 1",
			);
			const response = await timed("HTTP request from the machine", () =>
				host.fetch("http://127.0.0.1:8765/note.txt"),
			);
			assert.equal(response.status, 200);
			assert.equal(await response.text(), text);

			// A terminal, kept on the machine.
			const terminals = host.terminals!;
			let seen = "";
			const terminal = await terminals.open({
				cwd: host.home,
				cols: 80,
				rows: 24,
				keep: { scope: "boxd-live" },
				onData: (bytes) => {
					seen += new TextDecoder().decode(bytes);
				},
			});
			terminal.write(new TextEncoder().encode("echo terminal-$((6*7))\n"));
			await eventually(() => seen.includes("terminal-42"));
			assert.ok(seen.includes("terminal-42"), seen);
			const kept = await terminals.list("boxd-live");
			assert.equal(kept.length, 1, "the terminal is kept on the machine");
			await terminals.close("boxd-live", kept[0]!.id);

			// A session's agent works there through the worker's own relayed connection.
			const h = await timed("start a session on the machine", () => w.session(box, ids.folder("/home/boxd")));
			h.respond([
				...calls("bash", { command: "mkdir -p work && cd work && echo hello > a.txt && uname -m" }),
				...calls("read", { path: "work/a.txt" }),
				...calls("write", { path: "work/b.txt", content: "one\ntwo\n" }),
				...calls("edit", { path: "work/b.txt", edits: [{ oldText: "two", newText: "three" }] }),
				...calls("bash", { command: "cat work/b.txt" }),
			]);
			for (const step of ["bash", "read", "write", "edit", "bash"]) {
				const settled = await timed(`agent ${step}`, () => h.ask(`do ${step}`, context));
				assert.equal(settled.status, "done", JSON.stringify(settled));
			}
			const results = h.results();
			console.log(
				`[live] tool results: ${JSON.stringify(results.map((r) => [r.tool, r.isError, r.text.slice(0, 80)]))}`,
			);
			assert.ok(
				results.every((r) => !r.isError),
				"every tool ran",
			);
			assert.match(results.at(-1)!.text, /one\nthree/);

			// Hibernated: the next command wakes it.
			await timed("hibernate", () =>
				w.asOwner(async (ctx) => {
					const ref = await ctx.get(BoxdMachine.contract, { workspace: w.pi, thing: box });
					await ref.hibernate!(ctx);
				}),
			);
			h.respond(calls("bash", { command: "cat work/a.txt" }));
			const woke = await timed("agent bash after hibernation (wakes)", () => h.ask("again", context));
			assert.equal(woke.status, "done");
			assert.match(h.results().at(-1)!.text, /hello/);

			// A server restart: the session goes on.
			await timed("server restart", () => w.restart());
			const again = await timed("reach after restart", () => w.reach(box));
			assert.match((await run(again.env, "cat /home/boxd/work/a.txt")).output, /hello/);
			const h2 = await timed("a session after restart", () => w.session(box, ids.folder("/home/boxd")));
			h2.respond(calls("bash", { command: "echo after-restart" }));
			assert.equal((await h2.ask("go", context)).status, "done");
			assert.match(h2.results().at(-1)!.text, /after-restart/);

			// A second machine beside it.
			if (ATTACH !== undefined) {
				const other = await w.makeMachine("Attached box", { kind: "attach", account, machine: ATTACH });
				await w.phaseIs(other as BoxdMachineId, "ready");
				const h3 = await w.session(other, ids.folder("/home/boxd"));
				h2.respond(calls("bash", { command: "sleep 2; hostname" }));
				h3.respond(calls("bash", { command: "sleep 2; hostname" }));
				const both = await timed("two sessions on two machines at once", () =>
					Promise.all([h2.ask("one", context), h3.ask("two", context)]),
				);
				assert.deepEqual(
					both.map((s) => s.status),
					["done", "done"],
				);
				const names = [h2.results().at(-1)!.text.trim(), h3.results().at(-1)!.text.trim()];
				console.log(`[live] hostnames: ${JSON.stringify(names)}`);
				assert.notEqual(names[0], names[1]);
			}

			// The plugin's own delete, of the machine this test created.
			await timed("delete at boxd", () =>
				w.asOwner(async (ctx) => {
					const ref = await ctx.get(BoxdMachine.contract, { workspace: w.pi, thing: box });
					await assert.rejects(ref.deleteOnBoxd!({ name: "not its name" }, ctx));
					await ref.deleteOnBoxd!({ name: facts!.name }, ctx);
				}),
			);
			await w.phaseIs(box, "deleted");
			await assert.rejects(api.get(facts!.id), /notFound|not found/i);
			console.log(`[live] deleted machine ${facts!.id}`);
		} finally {
			await api.close();
		}
	});

	it("lets an idle machine hibernate while Pi holds it, and wakes it at the next command", async () => {
		const box = await w.makeMachine("Sleepy box", {
			kind: "create",
			account,
			settings: { size: "1x4", hibernateAfterMinutes: 1 },
		});
		await w.phaseIs(box, "ready");
		const facts = await factsOf(box);
		console.log(`[live] created machine ${facts.id} ${facts.name}`);
		created.push({ box, name: facts.name });
		const api = sdkApi(KEY!, { org: ORG, region: REGION });
		try {
			const h = await w.session(box, ids.folder("/home/boxd"));
			h.respond(calls("bash", { command: "echo awake" }));
			assert.equal((await h.ask("go", context)).status, "done");
			const host = await w.reach(box);
			assert.match((await run(host.env, "echo kept")).output, /kept/);
			// Pi keeps its connections (the server's and the session's); nothing runs. boxd hibernates it once idle.
			const idleSince = performance.now();
			let status = "";
			for (let i = 0; i < 60 && status !== "hibernated"; i++) {
				await new Promise((r) => setTimeout(r, 10_000));
				status = (await api.get(facts.id)).status;
			}
			const asleepAfter = Math.round((performance.now() - idleSince) / 1000);
			console.log(`[live] idle machine hibernated after ${asleepAfter} s (status ${status})`);
			assert.equal(status, "hibernated", "boxd hibernated the idle machine Pi was holding");
			h.respond(calls("bash", { command: "echo woke" }));
			const woke = await timed("agent bash on the hibernated machine (wakes it)", () => h.ask("again", context));
			assert.equal(woke.status, "done");
			assert.match(h.results().at(-1)!.text, /woke/);
			assert.match((await run((await w.reach(box)).env, "echo again")).output, /again/, "Files' way too");
			await deleteOnBoxd(box, facts.name);
			await assert.rejects(api.get(facts.id));
			console.log(`[live] deleted machine ${facts.id}`);
		} finally {
			await api.close();
		}
	});

	it("never gives a session's worker the key: its environment, its memory and Pi's files", async () => {
		const box = await w.makeMachine("Key check box", {
			kind: "create",
			account,
			settings: { size: "1x4", hibernateAfterMinutes: 10 },
		});
		await w.phaseIs(box, "ready");
		const facts = await factsOf(box);
		console.log(`[live] created machine ${facts.id} ${facts.name}`);
		created.push({ box, name: facts.name });
		// A real session: its worker is a process of its own, forked by the server.
		const owner = { kind: "person", person: w.owner.person, name: w.owner.name } as const;
		const provider = await testModelProvider(
			w.t,
			{
				workspace: w.pi,
				by: owner,
				script: [
					callAnswer("codemode", {
						code: 'return await tools.bash({ command: "echo from-the-worker > key-check.txt; uname -n >> key-check.txt" });',
					}),
					"Done.",
				],
			},
			context,
		);
		const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
		const session = await w.t.host.root(async (ctx) => {
			const things = await ctx.get(Things, {});
			const by = { kind: "person", person: w.owner.person } as const;
			const location = { kind: "folder", location: { machine: box, folder: "/home/boxd" } } as const;
			const made = await makeWorkspace(
				things,
				SessionWorkspace,
				{ workspace: w.pi, name: "Key check", input: { model, location }, by },
				ctx,
			);
			return sessionOf(made.workspace);
		}, context);
		const transcript = await (await w.t.client(owner, context)).root(async (ctx) => {
			const things = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
			const [row] = (await until(things.list, (list) => list.rows.length > 0, within("the agent's row", ctx))).rows;
			const agent = await ctx.get(AgentKind.contract, { workspace: session, thing: idOf(AgentKind, row!)! });
			const main = (await until(agent.main, (key) => key !== null, within("the main conversation", ctx)))!;
			const feed = await ctx.get(AgentConversation, { session, conversation: main });
			await withTicks(feed, "send")!.submit({ parts: ["Run it."], whenBusy: "steer", requestId: uuidv7() }, ctx);
			const read = withTicks(feed, "read")!;
			await until(read.view, (view) => JSON.stringify(view ?? "").includes("Done."), within("the answer", ctx));
			const { items } = await read.entries({ limit: 50, order: "descending" }, ctx);
			return JSON.stringify(items);
		}, context);
		const ran = await run((await w.reach(box)).env, "cat /home/boxd/key-check.txt");
		assert.equal(
			ran.output,
			`from-the-worker\n${facts.name}\n`,
			`the worker ran bash on the machine: ${transcript.slice(-600)}`,
		);
		const state = (await w.t.workers(context))[session];
		assert.ok(state !== undefined && "pid" in state, JSON.stringify(state));
		const worker = occurrences(state.pid, KEY!);
		const server = occurrences(process.pid, KEY!);
		console.log(
			`[live] key in the worker (pid ${state.pid}): environment ${worker.environ}, memory ${worker.memory}; in the server (control): memory ${server.memory > 0 ? "found" : "none"}`,
		);
		assert.ok(server.memory > 0, "the scan finds the key where it is: the server's own memory");
		assert.deepEqual(worker, { environ: 0, memory: 0 }, "the worker never had the key");
		assert.equal(filesHolding(w.t.dataDir, KEY!), 0, "no file of Pi's data folder holds the key");
		await deleteOnBoxd(box, facts.name);
		console.log(`[live] deleted machine ${facts.id}`);
	});
});

/** A machine's facts at boxd as the plugin keeps them. */
async function factsOf(box: BoxdMachineId) {
	const facts = await w.asOwner(async (ctx) => {
		const ref = await ctx.get(BoxdMachine.contract, { workspace: w.pi, thing: box });
		return until(ref.boxd!, (now) => now !== null, within("the facts", ctx));
	});
	return facts!;
}

/** Deletes a machine this test created, through the plugin's own Delete on boxd, and waits for it. */
async function deleteOnBoxd(box: BoxdMachineId, name: string) {
	await w.asOwner(async (ctx) => {
		const ref = await ctx.get(BoxdMachine.contract, { workspace: w.pi, thing: box });
		await ref.deleteOnBoxd!({ name }, ctx);
	});
	await w.phaseIs(box, "deleted");
	const at = created.findIndex((one) => one.box === box);
	if (at >= 0) created.splice(at, 1);
}
