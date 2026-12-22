// Writes the store `test/store.test.ts` opens, with the code of the commit it is run in: a connection, a created
// machine and an attached one. `store-early.db` was written this way by the first build people installed. To add one for a
// later version, check that version out beside this one, copy this folder's two .ts files into it, and run there:
//   node --import @earendil-works/pi-roam/v1/testing/register test/fixtures/write-store.ts <store file>
// The records below have the shapes of the version that wrote `store-early.db` (accounts and machines at version 1),
// so they are cast: today's types have more fields.

import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import type { BoxdAccountId, BoxdMachineId } from "../../contract.ts";
import { messages } from "../../messages.ts";
import { BoxdStore } from "../../store.ts";
import { onStore } from "./store-host.ts";

const path = process.argv[2];
if (path === undefined) throw new Error("usage: write-store.ts <store file>");
await onStore(path, async (host) => {
	const store = await host.get(BoxdStore, {}, context);
	const account = "account-1" as BoxdAccountId;
	await store.setAccount(
		{
			thing: account,
			account: {
				org: "acme",
				region: "nyc",
				token: "vault-token",
				keySavedAt: 1_766_000_000_000,
				revision: 2,
				problem: null,
			} as never,
		},
		context,
	);
	const facts = { name: "t-made", region: "nyc", status: "running" };
	await store.setMachine(
		{
			thing: "machine-made" as BoxdMachineId,
			machine: {
				account,
				origin: "created",
				boxd: { id: "boxd-made", ...facts },
				settings: { size: "2x8", hibernateAfterMinutes: 30 },
				phase: "ready",
				problem: null,
				hibernateAfter: 1800,
				plannedName: "t-made",
			} as never,
		},
		context,
	);
	await store.setMachine(
		{
			thing: "machine-attached" as BoxdMachineId,
			machine: {
				account,
				origin: "attached",
				boxd: { id: "boxd-attached", name: "mine", region: "nyc", status: "hibernated" },
				settings: null,
				phase: "ready",
				problem: { message: messages.message("badKey"), details: "boxd refused the key" },
			} as never,
		},
		context,
	);
});
