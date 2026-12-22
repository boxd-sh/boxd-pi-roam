// Screenshots of the plugin's pages in a real browser (`openPage`: a Pi Roam server and headless Chromium), against
// real boxd: the place's Settings listing the connection and a machine, the connection's Settings, the machine's
// Settings, and the New sheet's form for each kind. Runs only with `PI_ROAM_BROWSER_TESTS=1`, `CHROMIUM_BIN`,
// `BOXD_API_KEY` and `BOXD_PI_ROAM_ATTACH` (a machine to attach: nothing is created); the PNGs go to
// `BOXD_PI_ROAM_SHOTS` (default `screens/`).

import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { type OpenedPage, openPage, owner, within } from "@earendil-works/pi-roam/v1/testing";
import { BoxdAccount, BoxdDraft, BoxdMachine } from "../../contract.ts";
import { PLUGIN } from "./live-world.ts";

const KEY = process.env.BOXD_API_KEY;
delete process.env.BOXD_API_KEY;
const ATTACH = process.env.BOXD_PI_ROAM_ATTACH;
const SHOTS = process.env.BOXD_PI_ROAM_SHOTS ?? "screens";
const SKIP =
	process.env.PI_ROAM_BROWSER_TESTS !== "1" || process.env.CHROMIUM_BIN === undefined
		? "browser tests run only with PI_ROAM_BROWSER_TESTS=1 and CHROMIUM_BIN"
		: KEY === undefined || ATTACH === undefined
			? "needs BOXD_API_KEY and BOXD_PI_ROAM_ATTACH"
			: false;

let page: OpenedPage;

describe("the plugin's pages", { skip: SKIP }, () => {
	before(async () => {
		await mkdir(SHOTS, { recursive: true });
		page = await openPage(
			{
				plugins: [PLUGIN],
				as: (server) => owner(server, context),
				viewport: { width: 1280, height: 900, phone: false },
			},
			context,
		);
	});
	after(() => page?.close(context));

	it("shows the connection and the machine in Settings, and their forms", async () => {
		const t = page.server;
		const me = { kind: "person", person: page.as.person, name: page.as.name } as const;
		const by = { kind: "person", person: page.as.person } as const;
		const pi = await t.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
		const handle = await t.host.root(
			async (ctx) => (await ctx.get(BoxdDraft, { workspace: pi, account: "" })).stageKey({ key: KEY! }, ctx),
			context,
			{ principal: me },
		);
		const input = { key: handle, org: process.env.BOXD_ORG ?? "", region: process.env.BOXD_REGION ?? "" };
		const { account, machine } = await t.host.root(async (ctx) => {
			const things = await ctx.get(Things, {});
			const made = await makeThing(things, BoxdAccount, { workspace: pi, name: "boxd", input, by }, ctx);
			const box = await makeThing(
				things,
				BoxdMachine,
				{ workspace: pi, name: "Build box", input: { kind: "attach", account: made.thing, machine: ATTACH! }, by },
				ctx,
			);
			return { account: made.thing, machine: box.thing };
		}, context);
		// The machine connected once, so its Settings show its status.
		await t.host.root(
			async (ctx) => {
				const ref = await ctx.get(BoxdMachine.contract, { workspace: pi, thing: machine });
				await until(ref.boxd!, (now) => now !== null, within("the facts", ctx));
			},
			context,
			{ principal: me },
		);
		const shoot = async (name: string, path: string, ready: string) => {
			await page.open(path);
			await page.browser.wait(`document.querySelector(${JSON.stringify(ready)}) !== null`);
			await new Promise((r) => setTimeout(r, 500));
			await page.browser.screenshot(join(SHOTS, `${name}.png`));
		};
		await shoot("account-settings", `/at/w/${pi}/t/${account}/settings`, "[data-boxd-account-settings]");
		await shoot("machine-settings", `/at/w/${pi}/t/${machine}/settings`, "[data-boxd-machine-settings]");
		await shoot("global-settings", `/w/${pi}/settings`, "body");
	});
});
