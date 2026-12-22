// The plugin on the server: its store, its writer (keys, boxd calls, the relay), the two kinds, the draft, the
// workers' targets and the machine kind's connector.

import { contribute, defineFacet, type FacetHost, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { MachineHosts } from "@earendil-works/pi-roam/v1/server/environments";
import { type AccessOptions, BoxdAccess, defaultOptions, serveAccess } from "./access.ts";
import { boxdConnector } from "./connector.ts";
import { serveKinds } from "./kinds.ts";
import { machinesPlugin } from "./plugin.ts";
import { servePreviews } from "./preview-server.ts";
import { serveStore } from "./store.ts";

/** Serves the plugin on `host`, talking to boxd as `options` says. */
export function servePlugin(host: FacetHost<PiRoamPrincipal>, options: AccessOptions): void {
	serveStore(host);
	serveAccess(host, options);
	serveKinds(host);
	servePreviews(host);
	contribute(host, machinesPlugin.id("connector"), (self) => {
		self.contribute(MachineHosts, boxdConnector(self.get(BoxdAccess, {})));
	});
}

export default defineFacet((host) => servePlugin(host, defaultOptions()));
