// The plugin's server facet as the server tests load it: `server.ts`'s `servePlugin`, with boxd replaced by the
// test's own (`boxd`, set by each test) and Pi Roam's pi-env daemon for this computer.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { piEnvDaemons } from "@earendil-works/pi-roam/v1/server";
import type { BoxdApi, BoxdPlace } from "../boxd-api.ts";
import type { Fetcher } from "../preview.ts";
import { servePlugin } from "../server.ts";

/** What the facet's connections are made with: the test sets it, and reads the keys and places they got. */
export const testBoxd: {
	api: BoxdApi | undefined;
	made: { key: string; place: BoxdPlace }[];
	/** The machine name prefix, as the server's environment gives it; a test may change it, as a restart would. */
	prefix: string;
	/** What answers a preview's address when it is checked. */
	fetch: Fetcher;
} = { api: undefined, made: [], prefix: "t-", fetch: () => Promise.resolve(new Response("", { status: 404 })) };

export default defineFacet((host) =>
	servePlugin(host, {
		apiOf: (key, place) => {
			testBoxd.made.push({ key, place });
			if (testBoxd.api === undefined) throw new Error("no test boxd");
			return testBoxd.api;
		},
		daemonPath: () => piEnvDaemons().local,
		get namePrefix() {
			return testBoxd.prefix;
		},
		extraLabels: { suite: "server" },
		idleMs: 60_000,
		fetch: (url, init) => testBoxd.fetch(url, init),
	}),
);
