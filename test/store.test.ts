// The plugin's stored data across versions: a store written by an earlier build opens with this one and reads back as
// it was written (Pi Roam's docs/data.md: every change to stored data bumps its version, with a migration, and a test
// like this one). `fixtures/store-early.db` was written by the first build people installed
// (`fixtures/write-store.ts` says how); `fixtures/store-public-preview.db` holds a preview stored before private
// previews (`fixtures/write-preview.ts`); `fixtures/store-main.db` was written by main at a066bd1 with both scripts.

import assert from "node:assert/strict";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import type { BoxdAccountId, BoxdMachineId } from "../contract.ts";
import { BoxdStore, migratePreview } from "../store.ts";
import { onStore } from "./fixtures/store-host.ts";

let dir: string;
before(async () => {
	dir = await mkdtemp(join(tmpdir(), "boxd-pi-roam-store-"));
});
after(() => rm(dir, { recursive: true, force: true }));

describe("the store", () => {
	it("reads a version 1 or 2 preview (builds before private previews) with what it lacks unknown, as public", () => {
		const v1 = {
			preview: {
				port: 5173,
				before: "auto",
				domain: "box.nyc.boxd.sh",
				signIn: false,
				opened: { kind: "person", person: "p" },
			},
		};
		assert.deepEqual(migratePreview(v1).preview, {
			...v1.preview,
			name: "",
			title: "",
			at: 0,
			private: false,
			askPublic: false,
		});
		const v2 = { preview: { ...v1.preview, name: "Shop", title: "Shop", at: 1_766_000_000_000 } };
		assert.deepEqual(migratePreview(v2).preview, { ...v2.preview, private: false, askPublic: false });
		assert.deepEqual(migratePreview({ preview: null }), { preview: null });
	});

	it("opens a store an early build wrote and reads it back as written", async () => {
		const path = join(dir, "store.db");
		await copyFile(new URL("./fixtures/store-early.db", import.meta.url), path);
		await onStore(path, async (host) => {
			const store = await host.get(BoxdStore, {}, context);
			const account = await store.accounts.get("account-1" as BoxdAccountId, context);
			assert.deepEqual(account, {
				org: "acme",
				region: "nyc",
				token: "vault-token",
				keySavedAt: 1_766_000_000_000,
				revision: 2,
				problem: null,
				// Version 2: agents may create nothing until a person switches it on; nothing made or saved yet.
				agents: { on: false, max: 3, size: "2x8", deleteAfterHours: 24, maxSnapshots: 3 },
				agentMade: [],
				snapshotsMade: [],
			});
			const made = await store.machines.get("machine-made" as BoxdMachineId, context);
			assert.equal(made?.origin, "created");
			assert.deepEqual(made?.boxd, { id: "boxd-made", name: "t-made", region: "nyc", status: "running" });
			assert.equal(made?.plannedName, "t-made");
			assert.equal(made?.hibernateAfter, 1800);
			// Version 2: its place, maker and copy not known; no snapshot.
			assert.equal(made?.place, "");
			assert.equal(made?.madeBy, null);
			assert.equal(made?.copy, null);
			assert.equal(made?.snapshot, null);
			const attached = await store.machines.get("machine-attached" as BoxdMachineId, context);
			assert.equal(attached?.origin, "attached");
			assert.equal(attached?.problem?.details, "boxd refused the key");
			assert.equal(
				await store.holderOf({ boxd: "boxd-made", except: "none" as BoxdMachineId }, context),
				"machine-made",
			);
			// Today's code writes to it, and a later open reads that.
			await store.setMachine(
				{ thing: "machine-made" as BoxdMachineId, machine: { ...made!, phase: "deleted" } },
				context,
			);
		});
		await onStore(path, async (host) => {
			const store = await host.get(BoxdStore, {}, context);
			assert.equal((await store.machines.get("machine-made" as BoxdMachineId, context))?.phase, "deleted");
		});
	});

	it("opens a preview stored before private previews as a public one, and keeps all it had", async () => {
		const path = join(dir, "preview.db");
		await copyFile(new URL("./fixtures/store-public-preview.db", import.meta.url), path);
		await onStore(path, async (host) => {
			const store = await host.get(BoxdStore, {}, context);
			const kept = await store.previews.get("machine-made" as BoxdMachineId, context);
			assert.deepEqual(kept?.preview, {
				port: 5173,
				before: "auto",
				domain: "t-made.nyc.boxd.sh",
				signIn: false,
				opened: { kind: "agent", session: "s-1", conversation: "c-1" },
				name: "Shop",
				title: "Shop",
				at: 1_766_000_000_000,
				private: false,
				askPublic: false,
			});
		});
	});
});

describe("a store written by main before copies and private previews", () => {
	it("opens with its connection, machines and preview at today's versions", async () => {
		const path = join(dir, "main.db");
		await copyFile(new URL("./fixtures/store-main.db", import.meta.url), path);
		await onStore(path, async (host) => {
			const store = await host.get(BoxdStore, {}, context);
			const account = await store.accounts.get("account-1" as BoxdAccountId, context);
			assert.equal(account?.org, "acme");
			assert.deepEqual(account?.agents, { on: false, max: 3, size: "2x8", deleteAfterHours: 24, maxSnapshots: 3 });
			assert.deepEqual(account?.agentMade, []);
			assert.deepEqual(account?.snapshotsMade, []);
			const made = await store.machines.get("machine-made" as BoxdMachineId, context);
			assert.equal(made?.boxd?.id, "boxd-made");
			assert.equal(made?.copy, null);
			assert.equal(made?.madeBy, null);
			const preview = await store.previews.get("machine-made" as BoxdMachineId, context);
			assert.equal(preview?.preview?.port, 5173);
			assert.equal(preview?.preview?.private, false);
			// Today's writes land and read back.
			await store.patchAccount({ thing: "account-1" as BoxdAccountId, patch: { region: "fra" } }, context);
		});
		await onStore(path, async (host) => {
			const store = await host.get(BoxdStore, {}, context);
			assert.equal((await store.accounts.get("account-1" as BoxdAccountId, context))?.region, "fra");
		});
	});
});
