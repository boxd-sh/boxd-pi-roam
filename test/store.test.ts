// The plugin's stored data across versions: a store written by an earlier build opens with this one and reads back as
// it was written (Pi Roam's docs/data.md: every change to stored data bumps its version, with a migration, and a test
// like this one). `fixtures/store-early.db` was written by the first build people installed
// (`fixtures/write-store.ts` says how).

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
	it("reads a version 1 preview (builds before 0.1.0) with what it lacks unknown", () => {
		const v1 = {
			preview: {
				port: 5173,
				before: "auto",
				domain: "box.nyc.boxd.sh",
				signIn: false,
				opened: { kind: "person", person: "p" },
			},
		};
		assert.deepEqual(migratePreview(v1).preview, { ...v1.preview, name: "", title: "", at: 0 });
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
			});
			const made = await store.machines.get("machine-made" as BoxdMachineId, context);
			assert.equal(made?.origin, "created");
			assert.deepEqual(made?.boxd, { id: "boxd-made", name: "t-made", region: "nyc", status: "running" });
			assert.equal(made?.plannedName, "t-made");
			assert.equal(made?.hibernateAfter, 1800);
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
});
