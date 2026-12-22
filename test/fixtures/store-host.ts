// A host on a store file, with this plugin's store facet: for writing the old stores the store tests open, and for
// opening them with today's code.

import assert from "node:assert/strict";
import {
	BACKGROUND_CONTEXT as context,
	createHost,
	defineFacet,
	type Host,
	openStore,
	type PiRoamPrincipal,
	Server,
	sqliteBackend,
} from "@earendil-works/pi-roam/v1";
import { callerKey, openNodeSqliteDatabase } from "@earendil-works/pi-roam/v1/server";
import { machinesPlugin } from "../../plugin.ts";
import { serveStore } from "../../store.ts";

/** A host on the store file at `path` with the plugin's store loaded, for `work`; closed after it. */
export async function onStore(path: string, work: (host: Host<PiRoamPrincipal>) => Promise<void>): Promise<void> {
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(path)), context);
	const host = createHost<PiRoamPrincipal>({
		address: Server(),
		principal: { kind: "server" },
		principalKey: callerKey,
		store,
		onError: (error) => assert.fail(error.kind),
	});
	try {
		await host.load([{ name: machinesPlugin.name, facet: defineFacet((h) => serveStore(h)) }], context);
		await work(host);
	} finally {
		await host.close(context);
	}
}
