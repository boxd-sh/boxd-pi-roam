// Writes the store `test/store.test.ts` opens to check that a preview stored before private previews (the previews'
// version 2) reads back as a public one: a created machine with a preview open. `store-public-preview.db` was written
// this way with the code of 0.1.0 before private previews (copy this folder's .ts files into such a checkout and run
// there, as `write-store.ts` says).

import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import type { BoxdMachineId } from "../../contract.ts";
import { BoxdStore } from "../../store.ts";
import { onStore } from "./store-host.ts";

const path = process.argv[2];
if (path === undefined) throw new Error("usage: write-preview.ts <store file>");
await onStore(path, async (host) => {
	const store = await host.get(BoxdStore, {}, context);
	// The shape of a version 2 preview: today's has more members, so the type is not today's.
	const preview = {
		port: 5173,
		before: "auto",
		domain: "t-made.nyc.boxd.sh",
		signIn: false,
		opened: { kind: "agent", session: "s-1", conversation: "c-1" },
		name: "Shop",
		title: "Shop",
		at: 1_766_000_000_000,
	};
	await store.setPreview({ thing: "machine-made" as BoxdMachineId, preview: { preview } as never }, context);
});
