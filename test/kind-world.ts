// The server tests' world: Pi Roam's kind server with this plugin's server facet (boxd replaced by the test's own),
// the things, secrets and environments plugins beside it, a runtime with a data directory of its own, Pi's file vault
// ready, and Ann, an Admin of Pi.

import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	defineFacet,
	type PiRoamPrincipal,
	type PluginFacet,
	until,
} from "@earendil-works/pi-roam/v1";
import { FileVaultKind } from "@earendil-works/pi-roam/v1/secrets";
import { OneThing, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import {
	builtInPlugin,
	type KindServer,
	kindServer,
	type PagePerson,
	pluginFacet,
	standInConfig,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import type { BoxdApi } from "../boxd-api.ts";
import { BoxdAccount } from "../contract.ts";
import { machinesPlugin } from "../plugin.ts";
import testFacet, { testBoxd } from "./test-facet.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/** The world: see the file's head. */
export type KindWorld = {
	readonly k: KindServer<typeof BoxdAccount>;
	readonly ann: PagePerson;
	close(): Promise<void>;
};

/** Starts the world with `api` as boxd, and Pi Roam's built-in plugins `builtIns` beside it. */
export async function kindWorld(api: BoxdApi, builtIns: readonly string[] = []): Promise<KindWorld> {
	testBoxd.api = api;
	testBoxd.made = [];
	testBoxd.prefix = "t-";
	const dir = await mkdtemp(join(tmpdir(), "boxd-pi-roam-server-"));
	const dataDir = join(dir, "data");
	await mkdir(dataDir, { mode: 0o700 });
	// The base's runtime as Secrets (the file vault's key) and the relay (its socket's name) read it.
	const runtime: PluginFacet<PiRoamPrincipal> = {
		name: "pi.server",
		facet: defineFacet((host) =>
			host.serve(ServerRuntime, {
				compose: () =>
					({
						machine: { user: "ann", hostname: "test" },
						config: standInConfig(),
						dataDir,
					}) as unknown as ServerRuntime,
			}),
		),
	};
	const beside = [
		runtime,
		await pluginFacet(builtInPlugin("secrets"), "server", context),
		await pluginFacet(builtInPlugin("environments"), "server", context),
	];
	for (const name of builtIns) beside.push(await pluginFacet(builtInPlugin(name), "server", context));
	const k = await kindServer(
		{ name: machinesPlugin.name, root: ROOT, server: testFacet },
		BoxdAccount,
		context,
		beside,
	);
	const ann = await k.person("Ann");
	await k.role(k.pi, k.pi, { kind: "person", person: ann.person }, "admin");
	// Pi's file vault is made when its kind registers: a key saved before it is refused.
	await k.host.root(async (ctx) => {
		const vault = (await ctx.get(OneThing, { kind: FileVaultKind.name })).thing;
		await until(vault, (id) => id !== "", within("the file vault", ctx));
	}, context);
	return {
		k,
		ann,
		close: async () => {
			await k.close();
			await rm(dir, { recursive: true, force: true });
		},
	};
}
