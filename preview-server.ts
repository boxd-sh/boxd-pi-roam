// The live preview on the server (see `preview.ts`): each machine thing's preview as Pi's port forwards see it (one
// forward, `main`: the machine's main address, public only when it is an open link), the carrier that gives Pi's port
// forwards (Settings, the agents' tools, their cards) the boxd machine kind, the Preview panel's remote (`BoxdPreviews`,
// for a person with Edit on the machine: the only way to a private preview's link), and the page's frame sources: a
// boxd address may show in a frame of Pi's page. No forward, tool answer or transcript ever carries a preview's key.

import {
	type Admission,
	type AdmitSelf,
	allow,
	bool,
	type Ctx,
	constant,
	contribute,
	deny,
	type FacetHost,
	invalid,
	type MessageData,
	nul,
	type PiRoamPrincipal,
	sleep,
	str,
	union,
	untilAborted,
	type Watchable,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { type Forward, MachineForwards, type Opened } from "@earendil-works/pi-roam/v1/ports";
import { callerOfPrincipal, givesTo, Http } from "@earendil-works/pi-roam/v1/server";
import { type ForwardCarrier, ForwardCarriers } from "@earendil-works/pi-roam/v1/server/ports";
import { BoxdAccess } from "./access.ts";
import { BoxdMachine, BoxdMachineId, BoxdPreviews, type PreviewBy, PreviewView } from "./contract.ts";
import { messages } from "./messages.ts";
import { machinesPlugin } from "./plugin.ts";
import { MAIN_FORWARD, type Preview, previewView } from "./preview.ts";
import { BoxdStore } from "./store.ts";

/** The statuses boxd's address answers with its browser check instead of the app (a request would wake the machine). */
const SLEEPING: ReadonlySet<string> = new Set(["suspended", "hibernated", "stopped"]);

/** How often a held panel's machine status is read. */
const STATUS_MS = 20_000;

/** The sources a frame of Pi's page may show: boxd machines' addresses, in every region. */
const FRAME_CSP: Readonly<Record<string, readonly string[]>> = { "frame-src": ["https://*.boxd.sh"] };

/** One machine thing's preview, live: as Pi's port forwards see it, as the panel sees it, whether it was attached. */
const BoxdPreviewOf = machinesPlugin.local("preview-of", {
	version: 1,
	params: { machine: BoxdMachineId },
	members: { forwards: MachineForwards, view: union([PreviewView, nul()]), attached: bool(), name: str() },
});

/** Serves the previews' objects, the carrier and the frame sources on `host`. */
export function servePreviews(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(BoxdPreviewOf, ({ machine }, self) => {
		const store = self.get(BoxdStore, {});
		const stored = store.machines.at(machine);
		const preview = store.previews.at(machine);
		return {
			forwards: self.derive([stored, preview], ([now, kept]) =>
				forwardsOf(now.phase, now.boxd !== null, kept.preview),
			),
			view: self.derive([preview], ([kept]) => (kept.preview === null ? null : previewView(kept.preview))),
			attached: self.derive([stored], ([now]) => now.origin !== "created"),
			name: self.derive([stored], ([now]) => now.boxd?.name ?? ""),
		};
	});
	contribute(host, machinesPlugin.id("preview-carrier"), (self) => {
		const access = self.get(BoxdAccess, {});
		const live = Promise.withResolvers<Ctx<PiRoamPrincipal>>();
		// Held until the plugin stops: a context whose call settled gets nothing any more.
		self.onLive(async (ctx) => {
			live.resolve(ctx);
			await untilAborted(ctx);
		});
		/** Machine `machine`'s preview object (the ports plugin checked it is a boxd machine). */
		const previewOf = async (machine: MachineId) =>
			(await live.promise).get(BoxdPreviewOf, { machine: machine as string as BoxdMachineId });
		const carrier: ForwardCarrier = {
			kind: BoxdMachine.name,
			follow: async (machine, observer, context) => {
				const watch = await (await previewOf(machine)).forwards.watch(context);
				watch.start(async (call, ctx) => observer.advance(call, ctx));
				return { value: watch.value, detach: () => void watch.stop() };
			},
			read: async (machine) => (await previewOf(machine)).forwards.value,
			open: async (machine, request, context) => {
				// Pi's Settings and the agents' tools can't ask a person first: an attached machine refuses them.
				const view = await access.previewOpen(
					{
						thing: machine as string as BoxdMachineId,
						port: request.port,
						...(request.public === undefined ? {} : { public: request.public }),
						...(request.name === undefined || request.name === "" ? {} : { name: request.name }),
						by: byOf(request.opened),
						attached: false,
						replace: false,
					},
					context,
				);
				return forwardOfView(view);
			},
			// Pi's Settings, for a person (port forwards' Manage is for people only): a person's choice.
			setPublic: async (machine, request, context) => {
				const now = (await previewOf(machine)).forwards.value.forwards[0];
				if (now === undefined || now.forward !== request.forward)
					throw invalid("args", "boxd: no such preview", { message: messages.message("previewUnavailable") });
				const view = await access.previewSetPublic(
					{ thing: machine as string as BoxdMachineId, public: request.public },
					context,
				);
				return forwardOfView(view);
			},
			close: async (machine, forward, context) => {
				if (forward !== MAIN_FORWARD) return;
				await access.previewClose({ thing: machine as string as BoxdMachineId }, context);
			},
		};
		self.contribute(ForwardCarriers, [carrier]);
		self.contribute(Http, { csp: FRAME_CSP });
	});
	host.serve(
		BoxdPreviews,
		({ machine }, principal, _admitted, self) => {
			// Admitted only for a person with Edit on the machine (`admitEditor`).
			const { person } = principal as Extract<PiRoamPrincipal, { kind: "person" }>;
			const access = self.get(BoxdAccess, {});
			const of = self.get(BoxdPreviewOf, { machine });
			// Read from boxd's API while a page holds this: a status read wakes nothing.
			// Unknown (`null`) until the first read: the panel shows no frame before, so boxd's check never shows in it.
			const asleep = self.writable<boolean | null>(null);
			self.onLive(async (ctx) => {
				while (ctx.abortSignal?.aborted !== true) {
					try {
						// Only a machine with a preview open: the sessions' views hold this for every boxd machine.
						if (of.view.value === null) asleep.set(false);
						else asleep.set(SLEEPING.has(await access.previewStatus({ thing: machine }, ctx)));
					} catch {
						// Unknown now (a machine being created, boxd unreachable): the frame shows what the address says.
						asleep.set(false);
					}
					await sleep(STATUS_MS, ctx).catch(() => undefined);
				}
			});
			return {
				preview: of.view,
				attached: of.attached,
				name: of.name,
				asleep: self.derive([asleep], ([now]) => now),
				// Private unless the preview on this port is public already: Make public is its own step.
				open: async ({ port, attached, replace }, ctx) =>
					access.previewOpen({ thing: machine, port, by: { kind: "person", person }, attached, replace }, ctx),
				link: async (ctx) => access.previewLink({ thing: machine, fresh: false }, ctx),
				newLink: async (ctx) => access.previewLink({ thing: machine, fresh: true }, ctx),
				setPublic: async ({ public: open }, ctx) => access.previewSetPublic({ thing: machine, public: open }, ctx),
				close: async (ctx) => {
					await access.previewClose({ thing: machine }, ctx);
					return null;
				},
				check: async (ctx) => access.previewCheck({ thing: machine }, ctx),
				ports: async (ctx) => access.previewPorts({ thing: machine }, ctx),
				wake: async (ctx) => {
					await access.previewWake({ thing: machine }, ctx);
					asleep.set(false);
					return null;
				},
			};
		},
		{ admit: admitEditor },
	);
}

/** A machine thing's forwards for Pi: its one preview while the machine can show one, and whether it can now. */
function forwardsOf(phase: string, made: boolean, preview: Preview | null): MachineForwards {
	const forwards = preview === null ? [] : [forwardOfView(previewView(preview))];
	if (phase === "ready" && made) return { status: { kind: "ready" }, forwards };
	const problem = { message: messages.message("previewUnavailable") as MessageData, details: phase };
	return { status: { kind: "unavailable", problem }, forwards };
}

/**
 * A preview as Pi's port forwards show it: public only as an open link (not private, no boxd sign-in). `url` is the
 * address alone: a private preview's key stays in the Preview panel.
 */
function forwardOfView(view: PreviewView): Forward {
	const url = view.url;
	const open = !view.signIn && !view.private;
	return {
		forward: MAIN_FORWARD as Forward["forward"],
		port: view.port,
		name: view.name,
		public: open,
		opened: openedOf(view.opened),
		url,
		publicUrl: open ? url : null,
	};
}

/** Who opened a preview, as the ports plugin names them. */
function openedOf(by: PreviewBy): Opened {
	return by as unknown as Opened;
}

/** Who opened a preview, from the ports plugin's words. */
function byOf(opened: Opened): PreviewBy {
	return opened.kind === "person"
		? { kind: "person", person: opened.person }
		: { kind: "agent", session: opened.session, conversation: opened.conversation };
}

const EDITOR: Admission<Record<string, never>> = allow({});
const NOT_AN_EDITOR: Admission<never> = deny(
	"boxd: a preview needs Edit on the machine",
	messages.message("previewNoRight"),
);

/** `BoxdPreviews`' admission, live: a person whose answer on `machine` at `workspace` is a boxd machine's with Edit. */
function admitEditor(
	{ workspace, machine }: { readonly workspace: WorkspaceId; readonly machine: string },
	principal: PiRoamPrincipal,
	self: AdmitSelf,
): Watchable<Admission<Record<string, never>>> {
	const caller = callerOfPrincipal(principal);
	if (caller.kind !== "person") return constant(NOT_AN_EDITOR);
	return self.derive([givesTo(self, workspace, caller)], ([answers]) => {
		// `machine` is the caller's text: an inherited property of the answers is no answer.
		const answer = Object.hasOwn(answers, machine) ? answers[machine] : undefined;
		return answer?.kind === BoxdMachine.name && answer.ticks.includes("edit") ? EDITOR : NOT_AN_EDITOR;
	});
}
