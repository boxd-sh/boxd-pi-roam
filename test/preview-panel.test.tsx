// The Preview panel on page stand-ins:
// - nothing open: "Preview an app", the ports listening now as chips (read once), a port, Open preview, and the line
//   that it opens private; a machine Pi didn't make asks first;
// - private: the lock chip "Private" with Copy private link (and who can open it), New link and Make public (asked
//   once); the frame loads the private link (the path after `?to=`); an agent's ask to make it public shows a line with
//   Make public and Keep private; a browser that keeps the gate's cookie out of the frame gets the new tab; an app on
//   127.0.0.1 shows (the gate reaches it); a public preview's menu offers Make private;
// - open: one bar (boxd's mark, the port chip, the path, the link's chip, reload, new tab, the "…" menu with Copy link,
//   Change port and Close preview), the app's frame under it; the path loads on Enter; switching port asks first;
// - in the app's place: Wake while the machine sleeps (never boxd's check), the new tab behind a sign-in, the command for
//   an app on 127.0.0.1 only, Try again when nothing answers (or 502), the new tab for an app that refuses frames;
// - nothing answering: looks again by itself for a while (the app shows once it answers), then stops and leaves Try
//   again; never while the machine sleeps or the page is hidden, and not after a close or a switch of port;
// - the tab's name (the preview's, else its port) and the opener that shows the panel when the agents open a preview.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, type Writable } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { waitFor } from "@testing-library/dom";
import { BoxdPreviews, type ListeningPort, type PreviewCheck, type PreviewView } from "../contract.ts";
import { MachinePreview, OpenerOf, type Recheck, TabNameOf, tabNameOf } from "../preview-panel.tsx";
import machinesWeb from "../web.tsx";
import { assertListItemsInLists } from "./list-items.ts";

const session = ids.workspace("s1") as never;
const machine = "m1" as MachineId;
const URL_ = "https://t-box.nyc.boxd.sh";
const OK: PreviewCheck = {
	listening: "yes",
	answer: { status: 200, framable: true, signIn: false, challenge: false, title: "" },
	details: "",
};
const OPEN: PreviewView = {
	port: 5173,
	url: URL_,
	signIn: false,
	private: false,
	askPublic: false,
	opened: { kind: "person", person: "p" },
	name: "",
	title: "",
	at: Date.now(),
};
const PRIVATE: PreviewView = { ...OPEN, private: true };
const LINK = `${URL_}/__boxd-pi/open#k1`;

let page: PageStandIns | undefined;
afterEach(async () => {
	try {
		if (page !== undefined) assertListItemsInLists();
	} finally {
		await page?.close(context);
	}
	page = undefined;
});

type Opening = { port: number; attached: boolean; replace: boolean };
type Options = {
	attached?: boolean;
	preview?: PreviewView | null;
	check?: PreviewCheck;
	/** Each check's answer, from the number of checks so far (over `check`). */
	checkOf?: (checks: number) => PreviewCheck;
	asleep?: boolean | null;
	ports?: ListeningPort[];
};

/** A page with a stand-in of the machine's previews, rendering `render`; what it was asked. */
async function standIn(options: Options, render: () => import("react").ReactNode) {
	const opened: Opening[] = [];
	const calls: string[] = [];
	let links = 1;
	let preview: Writable<PreviewView | null> | undefined;
	let asleep: Writable<boolean | null> | undefined;
	const on = await pageStandIns(
		{
			builtIns: ["things"],
			facets: [{ name: "boxd.machines", facet: machinesWeb }],
			serve: [
				{
					serve: (host) =>
						host.serve(
							BoxdPreviews,
							(_params, _principal, _admitted, self) => {
								preview = self.writable<PreviewView | null>(options.preview ?? null);
								asleep = self.writable<boolean | null>(options.asleep === undefined ? false : options.asleep);
								return {
									preview: self.derive([preview], ([now]) => now),
									attached: constant(options.attached ?? false),
									name: constant("t-box"),
									asleep: self.derive([asleep], ([now]) => now),
									open: async (request) => {
										opened.push(request);
										const view: PreviewView = { ...PRIVATE, port: request.port, at: Date.now() };
										preview!.set(view);
										return view;
									},
									close: async () => {
										calls.push("close");
										preview!.set(null);
										return null;
									},
									check: async () => {
										calls.push("check");
										const checks = calls.filter((call) => call === "check").length;
										return options.checkOf?.(checks) ?? options.check ?? OK;
									},
									wake: async () => {
										calls.push("wake");
										asleep!.set(false);
										return null;
									},
									ports: async () => {
										calls.push("ports");
										return options.ports ?? [];
									},
									link: async () => {
										calls.push("link");
										return `${URL_}/__boxd-pi/open#k${links}`;
									},
									newLink: async () => {
										calls.push("newLink");
										return `${URL_}/__boxd-pi/open#k${++links}`;
									},
									setPublic: async ({ public: open }) => {
										calls.push(`setPublic ${open}`);
										const view: PreviewView = { ...preview!.value!, private: !open, askPublic: false };
										preview!.set(view);
										return view;
									},
								};
							},
							{ admit: () => constant(allow({})) },
						),
				},
			],
		},
		context,
	);
	page = on;
	on.render(render());
	return { on, opened, calls, preview: () => preview!, asleep: () => asleep! };
}

const panel = (options: Options, recheck?: Recheck) =>
	standIn(options, () => <MachinePreview machine={machine} recheck={recheck} session={session} />);

const el = (selector: string) =>
	waitFor(() => {
		const found = document.querySelector<HTMLElement>(selector);
		assert.ok(found !== null, selector);
		return found;
	});
const none = (selector: string) => assert.equal(document.querySelector(selector), null, selector);
const state = (name: string) => el(`[data-boxd-preview-state="${name}"]`);

async function typeIn(on: PageStandIns, selector: string, text: string) {
	const field = (await el(selector)) as HTMLInputElement;
	await on.user.clear(field);
	await on.user.type(field, text);
}

/** Looks again quickly, for the tests: every 20 ms for 300 ms, or every 40 ms for 10 s. */
const FAST: Recheck = { every: 20, for: 300 };
const SLOW: Recheck = { every: 40, for: 10_000 };
const count = (calls: readonly string[], call: string) => calls.filter((one) => one === call).length;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Makes the page hidden (a background tab) or visible again. */
function hidden(on: boolean) {
	if (on) Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
	else delete (document as { visibilityState?: unknown }).visibilityState;
	document.dispatchEvent(new Event("visibilitychange"));
}

describe("the Preview panel's tab name", () => {
	it("is the given name, else the page's title, else the port; a slug of the title gives way to it", () => {
		assert.equal(tabNameOf({ name: "Shop", title: "Pour", port: 5173 }), "Shop");
		assert.equal(tabNameOf({ name: "", title: "Pour", port: 5173 }), "Pour");
		assert.equal(tabNameOf({ name: "", title: "", port: 5173 }), ":5173");
		assert.equal(tabNameOf({ name: "two-worlds", title: "Two worlds", port: 3000 }), "Two worlds");
		assert.equal(tabNameOf({ name: "two-worlds", title: "", port: 3000 }), "two-worlds");
	});
});

describe("the Preview panel", () => {
	it("suggests the one port listening now, opens it, and frames the app", async () => {
		const { on, opened, calls } = await panel({
			ports: [
				{ port: 3000, loopback: true },
				{ port: 5173, loopback: false },
			],
		});
		assert.match((await state("suggest")).textContent!, /Port 5173 is listening/);
		assert.match(
			(await el("[data-boxd-preview-open-note]")).textContent!,
			/Private: the machine's address opens your app only with its private link/,
		);
		none("[data-boxd-preview-port]");
		await on.user.click(await el("[data-boxd-preview-open]"));
		await waitFor(() => assert.deepEqual(opened, [{ port: 5173, attached: false, replace: false }]));
		assert.equal((await el("[data-boxd-preview-frame]")).getAttribute("src"), LINK);
		assert.equal(calls.filter((c) => c === "ports").length, 1, "the ports are read once");
	});

	it("takes another port typed instead of the one suggested", async () => {
		const { on, opened } = await panel({ ports: [{ port: 5173, loopback: false }] });
		await on.user.click(await el("[data-boxd-preview-manual]"));
		await state("start");
		await typeIn(on, "[data-boxd-preview-port]", "8080");
		await on.user.click(await el("[data-boxd-preview-open]"));
		await waitFor(() => assert.deepEqual(opened, [{ port: 8080, attached: false, replace: false }]));
	});

	it("offers several listening ports as chips, the first one picked", async () => {
		const { on, opened } = await panel({
			ports: [
				{ port: 3000, loopback: true },
				{ port: 5173, loopback: false },
				{ port: 8080, loopback: false },
			],
		});
		assert.match((await state("start")).textContent!, /Preview an app/);
		assert.match((await el('[data-boxd-preview-port-pick="3000"]')).textContent!, /127\.0\.0\.1 only/);
		await waitFor(async () =>
			assert.equal(((await el("[data-boxd-preview-port]")) as HTMLInputElement).value, "5173"),
		);
		await on.user.click(await el('[data-boxd-preview-port-pick="8080"]'));
		await on.user.click(await el("[data-boxd-preview-open]"));
		await waitFor(() => assert.deepEqual(opened, [{ port: 8080, attached: false, replace: false }]));
	});

	it("asks first on a machine Pi didn't make", async () => {
		const { on, opened } = await panel({ attached: true });
		await typeIn(on, "[data-boxd-preview-port]", "5173");
		await on.user.click(await el("[data-boxd-preview-open]"));
		assert.match((await state("ask")).textContent!, /Change t-box's address\?.*Pi didn't make t-box/);
		assert.deepEqual(opened, [], "nothing opened before the answer");
		await on.user.click(await el("[data-boxd-preview-confirm]"));
		await waitFor(() => assert.deepEqual(opened, [{ port: 5173, attached: true, replace: false }]));
	});

	it("is one bar of named controls over the app", async () => {
		await panel({ preview: OPEN });
		const bar = await el("[role=toolbar]");
		const labels = [...bar.querySelectorAll("button, input")].map((b) => b.getAttribute("aria-label"));
		assert.deepEqual(labels, [
			"Port 5173: preview another port",
			"Path",
			"Anyone with this link can open your app. Click to copy it.",
			"Reload",
			"Open in new tab",
			"More",
		]);
		assert.equal((await el("[data-boxd-preview-port-button]")).textContent, ":5173");
		assert.equal(((await el("[data-boxd-preview-path]")) as HTMLInputElement).value, "/");
		assert.match((await el("[data-boxd-preview-public]")).textContent!, /Public/);
		await el("[data-boxd-preview-frame]");
	});

	it("loads the path typed on Enter, waking the machine first", async () => {
		const { on, calls } = await panel({ preview: OPEN });
		await typeIn(on, "[data-boxd-preview-path]", "/about{Enter}");
		await waitFor(() => assert.ok(calls.includes("wake")));
		await waitFor(async () =>
			assert.equal((await el("[data-boxd-preview-frame]")).getAttribute("src"), `${URL_}/about`),
		);
		assert.equal((await el("[data-boxd-preview-new-tab]")).getAttribute("data-href"), `${URL_}/about`);
	});

	it("asks before switching to another port", async () => {
		const { on, opened } = await panel({ preview: OPEN });
		await on.user.click(await el("[data-boxd-preview-port-button]"));
		await state("change");
		await typeIn(on, "[data-boxd-preview-port]", "8080");
		await on.user.click(await el("[data-boxd-preview-open]"));
		assert.match((await state("ask")).textContent!, /Switch to port 8080\?/);
		assert.deepEqual(opened, []);
		await on.user.click(await el("[data-boxd-preview-confirm]"));
		await waitFor(() => assert.deepEqual(opened, [{ port: 8080, attached: false, replace: true }]));
	});

	it("loads nothing, and checks nothing, before it knows whether the machine sleeps", async () => {
		const { calls, asleep } = await panel({ preview: OPEN, asleep: null });
		await el("[data-boxd-preview-waiting]");
		none("[data-boxd-preview-frame]");
		await new Promise((r) => setTimeout(r, 50));
		assert.equal(calls.includes("check"), false, "a check would wake the machine");
		asleep().set(false);
		await el("[data-boxd-preview-frame]");
		await waitFor(() => assert.ok(calls.includes("check")));
	});

	it("shows its own Wake while the machine sleeps, never boxd's check, then the app", async () => {
		const { on, calls } = await panel({ preview: OPEN, asleep: true });
		assert.match((await state("asleep")).textContent!, /This machine is asleep/);
		none("[data-boxd-preview-frame]");
		await on.user.click(await el("[data-boxd-preview-wake]"));
		await waitFor(() => assert.ok(calls.includes("wake")));
		await el("[data-boxd-preview-frame]");
	});

	it("offers the new tab where boxd asks for a sign-in", async () => {
		await panel({ preview: { ...OPEN, signIn: true } });
		assert.match((await state("sign-in")).textContent!, /asks for a boxd sign-in/);
		assert.match((await el("[data-boxd-preview-public]")).textContent!, /Sign-in/);
		none("[data-boxd-preview-frame]");
	});

	it("says what to do when the app can't show: 127.0.0.1 only, nothing answering, no frames", async () => {
		const cases: [PreviewCheck, string, RegExp][] = [
			[{ ...OK, listening: "loopback" }, "loopback", /npx vite --host 0\.0\.0\.0 --port 5173/],
			[{ ...OK, listening: "no" }, "nothing", /Nothing answers on port 5173/],
			[{ ...OK, answer: { ...OK.answer!, status: 502 } }, "nothing", /Try again/],
			[{ ...OK, answer: { ...OK.answer!, framable: false } }, "no-frame", /can't show in a frame/],
		];
		for (const [check, name, words] of cases) {
			await panel({ preview: OPEN, check });
			assert.match((await state(name)).textContent!, words);
			none("[data-boxd-preview-frame]");
			await page?.close(context);
			page = undefined;
		}
	});

	it("looks again while nothing answers, and shows the app once it does, by itself", async () => {
		const NOTHING: PreviewCheck = { ...OK, listening: "no" };
		const { calls } = await panel({ preview: OPEN, checkOf: (n) => (n < 4 ? NOTHING : OK) }, FAST);
		await state("nothing");
		await el("[data-boxd-preview-frame]");
		const checks = count(calls, "check");
		assert.equal(checks, 4);
		await pause(150);
		assert.equal(count(calls, "check"), checks, "no look once the app answers");
	});

	it("stops looking after a while and leaves Try again, which still checks", async () => {
		const { on, calls } = await panel(
			{ preview: OPEN, check: { ...OK, answer: { ...OK.answer!, status: 502 } } },
			FAST,
		);
		await state("nothing");
		await pause(FAST.for + 150);
		const checks = count(calls, "check");
		assert.ok(checks >= 3 && checks <= 1 + FAST.for / FAST.every, `looked ${checks - 1} times in the window`);
		await pause(150);
		assert.equal(count(calls, "check"), checks, "no look after the window");
		await on.user.click(await el("[data-boxd-preview-try-again]"));
		await waitFor(() => assert.equal(count(calls, "check"), checks + 1));
	});

	it("doesn't look while the machine sleeps or the page is hidden", async () => {
		const { calls, asleep } = await panel({ preview: OPEN, check: { ...OK, listening: "no" } }, SLOW);
		await state("nothing");
		await waitFor(() => assert.ok(count(calls, "check") >= 2));
		hidden(true);
		try {
			await pause(SLOW.every);
			const checks = count(calls, "check");
			await pause(SLOW.every * 3);
			assert.equal(count(calls, "check"), checks, "no look while the page is hidden");
			hidden(false);
			await waitFor(() => assert.ok(count(calls, "check") > checks, "looks again once visible"));
		} finally {
			hidden(false);
		}
		asleep().set(true);
		await state("asleep");
		const checks = count(calls, "check");
		await pause(SLOW.every * 3);
		assert.equal(count(calls, "check"), checks, "no look at a sleeping machine (a check would wake it)");
		assert.equal(calls.includes("wake"), false);
	});

	it("stops looking when the preview closes or switches port", async () => {
		const closing = await panel({ preview: OPEN, check: { ...OK, listening: "no" } }, SLOW);
		await state("nothing");
		await waitFor(() => assert.ok(count(closing.calls, "check") >= 2));
		await closing.on.user.click(await el("[data-boxd-preview-more]"));
		await closing.on.user.click(await el("[data-boxd-preview-close]"));
		await el("[data-boxd-preview-closed]");
		const checks = count(closing.calls, "check");
		await pause(SLOW.every * 3);
		assert.equal(count(closing.calls, "check"), checks, "no look after close");
		await page?.close(context);
		page = undefined;
		const NOTHING: PreviewCheck = { ...OK, listening: "no" };
		let port = OPEN.port;
		const switching = await panel({ preview: OPEN, checkOf: () => (port === OPEN.port ? NOTHING : OK) }, SLOW);
		await state("nothing");
		await waitFor(() => assert.ok(count(switching.calls, "check") >= 2));
		port = 3000;
		switching.preview().set({ ...OPEN, port, at: OPEN.at + 1 });
		await el("[data-boxd-preview-frame]");
		const after = count(switching.calls, "check");
		await pause(SLOW.every * 3);
		assert.equal(count(switching.calls, "check"), after, "the old port's looks stopped with the switch");
	});

	it("closes the preview from its menu and says what stays reachable", async () => {
		const { on, calls } = await panel({ preview: OPEN });
		await on.user.click(await el("[data-boxd-preview-more]"));
		await on.user.click(await el("[data-boxd-preview-close]"));
		await waitFor(() => assert.ok(calls.includes("close")));
		assert.match((await el("[data-boxd-preview-closed]")).textContent!, /stays reachable, as the README explains/);
	});

	it("is private: the lock chip, its menu, and the frame on the private link", async () => {
		const { on, calls } = await panel({ preview: PRIVATE, check: { ...OK, listening: "loopback" } });
		const bar = await el("[role=toolbar]");
		await waitFor(async () =>
			assert.equal((await el("[data-boxd-preview-frame]")).getAttribute("src"), LINK, "127.0.0.1 is fine"),
		);
		const labels = [...bar.querySelectorAll("button, input")].map((b) => b.getAttribute("aria-label"));
		assert.equal(labels[2], "The machine's address opens your app only with its private link.");
		assert.match((await el("[data-boxd-preview-private]")).textContent!, /Private/);
		none("[data-boxd-preview-public]");
		await on.user.click(await el("[data-boxd-preview-private]"));
		assert.match(
			(await el("[data-boxd-preview-copy-private]")).textContent!,
			/Copy private link.*Anyone with this link can open it until you close the preview/,
		);
		await on.user.click(await el("[data-boxd-preview-new-link]"));
		await waitFor(() => assert.ok(calls.includes("newLink")));
		await waitFor(async () =>
			assert.equal((await el("[data-boxd-preview-frame]")).getAttribute("src"), `${URL_}/__boxd-pi/open#k2`),
		);
		assert.match((await el("[data-boxd-preview-notice]")).textContent!, /old one no longer opens/);
		await typeIn(on, "[data-boxd-preview-path]", "/about{Enter}");
		await waitFor(async () =>
			assert.equal(
				(await el("[data-boxd-preview-frame]")).getAttribute("src"),
				`${URL_}/__boxd-pi/open?to=%2Fabout#k2`,
			),
		);
		assert.equal((await el("[data-boxd-preview-new-tab]")).getAttribute("data-href"), null, "no key in the page");
	});

	it("asks once before it makes a private preview public", async () => {
		const { on, calls } = await panel({ preview: PRIVATE });
		await on.user.click(await el("[data-boxd-preview-private]"));
		await on.user.click(await el("[data-boxd-preview-make-public]"));
		assert.match((await state("ask-public")).textContent!, /Make the preview public\?.*Anyone with the address/);
		assert.ok(!calls.some((c) => c.startsWith("setPublic")), "nothing before the answer");
		await on.user.click(await el("[data-boxd-preview-confirm-public]"));
		await waitFor(() => assert.ok(calls.includes("setPublic true")));
		assert.match((await el("[data-boxd-preview-public]")).textContent!, /Public/);
		await waitFor(async () => assert.equal((await el("[data-boxd-preview-frame]")).getAttribute("src"), `${URL_}/`));
		// And back, from the menu.
		await on.user.click(await el("[data-boxd-preview-more]"));
		await on.user.click(await el("[data-boxd-preview-make-private]"));
		await waitFor(() => assert.ok(calls.includes("setPublic false")));
		await el("[data-boxd-preview-private]");
	});

	it("shows an agent's ask to make it public, answered by the person", async () => {
		const { on, calls } = await panel({ preview: { ...PRIVATE, askPublic: true } });
		assert.match(
			(await el("[data-boxd-preview-ask-public]")).textContent!,
			/The agent asks to make this preview public/,
		);
		await on.user.click(await el("[data-boxd-preview-keep-private]"));
		await waitFor(() => assert.ok(calls.includes("setPublic false")));
		await waitFor(() => none("[data-boxd-preview-ask-public]"));
	});

	it("offers the new tab when the browser keeps the gate's cookie out of the frame", async () => {
		await panel({ preview: PRIVATE });
		await el("[data-boxd-preview-frame]");
		// From another origin: nothing.
		window.dispatchEvent(
			new window.MessageEvent("message", { origin: "https://elsewhere.boxd.sh", data: { boxdPi: "blocked" } }),
		);
		await new Promise((r) => setTimeout(r, 30));
		await el("[data-boxd-preview-frame]");
		window.dispatchEvent(new window.MessageEvent("message", { origin: URL_, data: { boxdPi: "blocked" } }));
		assert.match((await state("blocked")).textContent!, /keeps the preview out of the panel.*Open in new tab/);
		none("[data-boxd-preview-frame]");
	});

	it("names its tab after the preview, else the app's title, else its port", async () => {
		const names: (string | undefined)[] = [];
		const { preview } = await standIn({ preview: OPEN }, () => (
			<TabNameOf machine={machine} onName={(name) => names.push(name)} session={session} />
		));
		await waitFor(() => assert.equal(names.at(-1), ":5173"));
		preview().set({ ...OPEN, title: "Pour" });
		await waitFor(() => assert.equal(names.at(-1), "Pour"));
		preview().set({ ...OPEN, title: "Pour", name: "Shop" });
		await waitFor(() => assert.equal(names.at(-1), "Shop"));
	});

	it("shows the panel when the agents open a preview, once", async () => {
		let shown = 0;
		const { preview } = await standIn({}, () => (
			<OpenerOf
				machine={machine}
				open={() => {
					shown++;
				}}
				session={session}
			/>
		));
		await new Promise((r) => setTimeout(r, 50));
		assert.equal(shown, 0);
		const agents = { ...OPEN, opened: { kind: "agent", session: "s", conversation: "c" } as const, at: Date.now() };
		preview().set(agents);
		await waitFor(() => assert.equal(shown, 1));
		preview().set({ ...agents });
		await new Promise((r) => setTimeout(r, 50));
		assert.equal(shown, 1, "the same preview isn't shown again");
	});
});
