// The machine kind's connector end to end on this computer (`local-boxd.ts`: a machine is a folder, and Pi Roam's own
// pi-env daemon runs there): Pi Roam's contract kit for every machine connector (`machineConnectorCases`), the daemon
// put there on the first connect and checked at every start, a daemon replaced on the machine put back, and a stream
// closed while idle (so boxd can hibernate the machine) that reconnects at the next command with a kept terminal still
// running.

import assert from "node:assert/strict";
import { chmod, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it, type TestContext } from "node:test";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { piEnvDaemons } from "@earendil-works/pi-roam/v1/server";
import { type MachineConnector, type MachineHost, MachineHosts } from "@earendil-works/pi-roam/v1/server/environments";
import { machineConnectorCases, within } from "@earendil-works/pi-roam/v1/testing";
import { ownTerminals } from "../connector.ts";
import { BoxdAccount, BoxdDraft, BoxdMachine, type BoxdMachineId } from "../contract.ts";
import { TOOLS_DIR } from "../daemon.ts";
import { type KindWorld, kindWorld } from "./kind-world.ts";
import { LocalBoxd } from "./local-boxd.ts";

const SKIP = piEnvDaemons().local === undefined ? "no pi-env daemon for this computer" : false;

let root: string;
before(async () => {
	root = await mkdtemp(join(tmpdir(), "boxd-pi-roam-local-"));
});
after(() => rm(root, { recursive: true, force: true }));

/**
 * A world with one attached local machine; its connector and machine thing. With `copies`, more boxd machines attached
 * beside it (`others`, in order): local machines share this computer's temporary folder, where pi-env keeps its
 * terminals, so each sees the kept terminals of the others as a fork or a machine made from a snapshot sees its
 * source's.
 */
async function localMachine(
	t: TestContext,
	hibernateAfter = 3600,
	copies: readonly string[] = [],
): Promise<{
	world: KindWorld;
	boxd: LocalBoxd;
	connector: MachineConnector;
	machine: BoxdMachineId;
	others: BoxdMachineId[];
}> {
	const boxd = new LocalBoxd(await mkdtemp(join(root, "m-")));
	boxd.add({ id: "local-1", name: "local", hibernateAfter });
	for (const id of copies) boxd.add({ id, name: id, hibernateAfter });
	const world = await kindWorld(boxd);
	t.after(async () => {
		boxd.stopAll();
		await world.close();
	});
	const { k, ann } = world;
	const key = await k.host.root(
		async (ctx) =>
			(await ctx.get(BoxdDraft, { workspace: k.pi, account: "" })).stageKey({ key: "local-test-key" }, ctx),
		context,
		{ principal: ann },
	);
	const by = { kind: "person", person: ann.person } as const;
	const account = await k.things.make(
		{ kind: BoxdAccount.name, name: "boxd", workspace: k.pi, input: { key, org: "", region: "" }, by },
		context,
	);
	const machine = (await k.things.make(
		{
			kind: BoxdMachine.name,
			name: "local",
			workspace: k.pi,
			input: { kind: "attach", account: account as string as never, machine: "local-1" },
			by,
		},
		context,
	)) as BoxdMachineId;
	const others: BoxdMachineId[] = [];
	for (const id of copies)
		others.push(
			(await k.things.make(
				{
					kind: BoxdMachine.name,
					name: id,
					workspace: k.pi,
					input: { kind: "attach", account: account as string as never, machine: id },
					by,
				},
				context,
			)) as BoxdMachineId,
		);
	const hosts = await k.host.registry(MachineHosts, context);
	const byKind = await until(hosts, (now) => now.has(BoxdMachine.name), within("the connector", context));
	return { world, boxd, connector: byKind.get(BoxdMachine.name)!, machine, others };
}

/** The file pi-env keeps for kept terminal `kept` in this computer's temporary folder (`<scope folder>/<id>.json`). */
async function keptRecord(kept: string): Promise<string> {
	for (const folder of await readdir(tmpdir())) {
		if (!folder.startsWith("pi-env-")) continue;
		for (const scope of await readdir(join(tmpdir(), folder)).catch(() => [])) {
			const file = join(tmpdir(), folder, scope, `${kept}.json`);
			if (
				await stat(file).then(
					() => true,
					() => false,
				)
			)
				return file;
		}
	}
	throw new Error(`no record of kept terminal ${kept}`);
}

/** A kept terminal of `scope` running `sleep` on `host`, detached; its kept id. */
async function keptSleep(host: MachineHost, scope: string): Promise<string> {
	const terminal = await host.terminals!.open({
		cwd: host.home,
		argv: ["sleep", "300"],
		cols: 80,
		rows: 24,
		keep: { scope, tag: { by: "test" } },
		onData: () => {},
	});
	const kept = terminal.kept;
	terminal.detach();
	assert.equal(typeof kept, "string");
	return kept as string;
}

describe("the connector, on this computer", { skip: SKIP }, () => {
	machineConnectorCases("boxd machine", async (t) => {
		const { connector, machine } = await localMachine(t);
		return { connector, machine };
	});

	it("puts the daemon on the machine once, and puts it back when it was changed there", async (t) => {
		const { boxd, connector, machine } = await localMachine(t);
		const first = await connector.connect(machine, context);
		const tools = join(boxd.home("local-1"), TOOLS_DIR);
		const [name] = (await readdir(tools)).filter((file) => file.startsWith("pi-env-"));
		assert.ok(name !== undefined, "the daemon is in pi-env's Tools folder");
		assert.equal(boxd.count("write"), 1);
		first.close();
		// Someone replaced it: the next start's check refuses it, and the right one is put back.
		await rm(join(tools, name), { force: true });
		await writeFile(join(tools, name), "#!/bin/sh\necho not pi-env\n");
		await chmod(join(tools, name), 0o755);
		const second = await connector.connect(machine, context);
		t.after(() => second.close());
		assert.equal(boxd.count("write"), 2, "uploaded again");
		assert.ok((await second.host.env.fileInfo(second.host.home, context)).ok);
	});

	it("closes an idle stream, reconnects at the next command, and keeps a kept terminal running", async (t) => {
		// Hibernates after 30 s: the plugin closes an idle stream after 15 s.
		const { boxd, connector, machine } = await localMachine(t, 30);
		const connection = await connector.connect(machine, context);
		t.after(() => connection.close());
		const { host } = connection;
		const terminal = await host.terminals!.open({
			cwd: host.home,
			cols: 80,
			rows: 24,
			keep: { scope: "boxd-test" },
			onData: () => {},
		});
		terminal.detach();
		const streams = boxd.calls.filter((c) => c === "stream").length;
		// Quiet for longer than the idle limit: the stream closes on its own.
		await new Promise((r) => setTimeout(r, 22_000));
		assert.equal(boxd.children.size, 0, "no stream to the machine is open while idle");
		// The same host: its pi-env connection starts a new stream at the next request.
		const again = host;
		const ran = await again.env.exec("echo back", { onOutput: () => {} }, context);
		assert.ok(ran.ok);
		assert.ok(boxd.calls.filter((c) => c === "stream").length > streams, "a new stream");
		const kept = await again.terminals!.list("boxd-test");
		assert.equal(kept.length, 1, "the kept terminal outlived the idle close");
		await again.terminals!.close("boxd-test", kept[0]!.id);
	});
	it("keeps a copy's terminals apart from its source's: it lists none of them and can't end one", async (t) => {
		// local-1 is the source; copy-1 a fork of it, copy-2 a copy of that copy: all three see one folder of holders.
		const { connector, machine, others } = await localMachine(t, 3600, ["copy-1", "copy-2"]);
		const source = await connector.connect(machine, context);
		const scope = `boxd-copy-test-${process.pid}`;
		const started: string[] = [];
		try {
			await copiesApart(source.host, scope, started, connector, others);
		} finally {
			// Before the world's end: the kept terminals outlive their connection.
			for (const kept of started) await source.host.terminals!.close(scope, kept).catch(() => {});
			source.close();
		}
	});

	it("keeps a machine's own terminals over a new connection", async (t) => {
		const { connector, machine } = await localMachine(t);
		const scope = `boxd-own-test-${process.pid}`;
		const before = await connector.connect(machine, context);
		const kept = await keptSleep(before.host, scope);
		// pi-env's own record of the terminal names the scope with the machine's boxd id, not Pi's thing id.
		assert.equal(JSON.parse(await readFile(await keptRecord(kept), "utf8")).scope, `${scope}@boxd:local-1`);
		before.close();
		const after = await connector.connect(machine, context);
		try {
			const listed = await after.host.terminals!.list(scope);
			assert.deepEqual(
				listed.map(({ id }) => id),
				[kept],
			);
			const attached = await after.host.terminals!.attach({ scope, id: kept, onData: () => {} });
			attached.detach();
		} finally {
			await after.host.terminals!.close(scope, kept);
		}
		assert.deepEqual(await after.host.terminals!.list(scope), []);
		after.close();
	});
});

/**
 * Two terminals kept on `source` (their ids in `started` as they start), then every machine of `others`, a copy of it:
 * it lists none of them, its close and attach reach none, it lists one it opens itself; then both still run on.
 */
async function copiesApart(
	source: MachineHost,
	scope: string,
	started: string[],
	connector: MachineConnector,
	others: readonly BoxdMachineId[],
): Promise<void> {
	const first = await keptSleep(source, scope);
	started.push(first);
	const second = await keptSleep(source, scope);
	started.push(second);
	for (const other of others) {
		const copy = await connector.connect(other, context);
		try {
			assert.deepEqual(await copy.host.terminals!.list(scope), [], "a copy lists none of its source's terminals");
			// ENOENT: what Pi's Kill in the Settings takes as a terminal already gone, ending nothing.
			await assert.rejects(copy.host.terminals!.close(scope, first), { code: "ENOENT" });
			await assert.rejects(copy.host.terminals!.attach({ scope, id: second, onData: () => {} }), { code: "ENOENT" });
			const own = await keptSleep(copy.host, scope);
			assert.deepEqual(
				(await copy.host.terminals!.list(scope)).map(({ id }) => id),
				[own],
				"a copy lists the terminals it opened itself",
			);
			await copy.host.terminals!.close(scope, own);
			assert.deepEqual(await copy.host.terminals!.list(scope), []);
		} finally {
			copy.close();
		}
	}
	const listed = await source.terminals!.list(scope);
	assert.deepEqual(
		listed.map(({ id }) => id),
		[first, second],
		"the source's terminals all run on",
	);
	assert.ok(listed.every(({ exitCode }) => exitCode === null));
}

describe("a machine's own kept terminals (`ownTerminals`)", () => {
	/** A fake machine's kept terminals: the scopes and ids each call got, and terminal `kept` in scope `at` alone. */
	function fake(at: string, kept: string) {
		const calls: string[] = [];
		const gone = () => Object.assign(new Error("no such terminal"), { code: "ENOENT" });
		const terminals = {
			open: async (options: { keep?: { scope: string } }) => {
				calls.push(`open ${options.keep?.scope}`);
				return { kept: "new" } as never;
			},
			attach: async (options: { scope: string; id: string }) => {
				calls.push(`attach ${options.scope} ${options.id}`);
				if (options.scope !== at || options.id !== kept) throw gone();
				return { kept } as never;
			},
			list: async (scope: string) => {
				calls.push(`list ${scope}`);
				return [];
			},
			close: async (scope: string, id: string) => {
				calls.push(`close ${scope} ${id}`);
				if (scope !== at || id !== kept) throw gone();
			},
		};
		return { calls, terminals: ownTerminals(terminals as never, "m-1") };
	}

	it("opens and lists in the machine's scope alone", async () => {
		const { calls, terminals } = fake("s@boxd:m-1", "k");
		await terminals.open({ cwd: "/", cols: 80, rows: 24, keep: { scope: "s" }, onData: () => {} });
		await terminals.list("s");
		assert.deepEqual(calls, ["open s@boxd:m-1", "list s@boxd:m-1"]);
	});

	it("attaches to and closes a terminal 0.1.0-dev kept in Pi's scope as given", async () => {
		const { calls, terminals } = fake("s", "k");
		await terminals.attach({ scope: "s", id: "k", onData: () => {} });
		await terminals.close("s", "k");
		assert.deepEqual(calls, ["attach s@boxd:m-1 k", "attach s k", "close s@boxd:m-1 k", "close s k"]);
	});

	it("tries no other scope for a terminal of the machine's own, and refuses one in neither", async () => {
		const { calls, terminals } = fake("s@boxd:m-1", "k");
		await terminals.close("s", "k");
		await assert.rejects(terminals.close("s", "other"), { code: "ENOENT" });
		assert.deepEqual(calls, ["close s@boxd:m-1 k", "close s@boxd:m-1 other", "close s other"]);
	});
});
