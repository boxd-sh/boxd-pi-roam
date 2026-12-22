// The Preview panel, a view of a session beside the chat: the app on the boxd machine the conversation works on, at the
// machine's main address, as a small browser. Open: one 40 px bar (boxd's mark, the port as a chip that switches port,
// the path, the link's chip, reload, a new tab, and a menu with Copy link, Change port and Close preview), then the app
// edge to edge, with a 2 px line under the bar while it loads. A private preview's chip is a lock, "Private", with a
// menu: Copy private link, New link, Make public (asked once). The frame opens it with its private link, which only
// this page gets; a browser that keeps the gate's cookie out of a frame (WebKit) gets a new tab instead. Every other state is one centred
// column: nothing open (the ports something listens on now, a port, Open preview), the machine asleep (Wake, through
// boxd's API: boxd's own browser check never shows here), an address behind boxd's sign-in, an app on 127.0.0.1 only,
// nothing answering, an app that refuses frames, a question before changing a machine Pi didn't make or switching port.
// Nothing answering right after an app starts is common: while the panel shows that state and the page is visible, it
// looks again every 2 s for 30 s from when the state first showed for that preview, then stops and leaves Try again. It
// never looks while the machine sleeps (a check wakes it), so a machine is kept awake by it for 30 s at most.
// Also here: the tab's name (the preview's name, else its port) and the opener that shows the panel beside the chat when
// the session's agents open a preview.

import { Button, CopyButton, IconButton, Input, Tooltip } from "@earendil-works/elanor-react";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import {
	ErrorLine,
	LockIcon,
	Menu,
	MoreHorizIcon,
	OpenInNewIcon,
	PublicIcon,
	RefreshIcon,
	useAction,
	useHeld,
	useMessages,
	usePopup,
} from "@earendil-works/pi-roam/v1/web";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import type { SideCommandsProps, SidePartProps, SideTabNameProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { type ComponentType, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
	type BoxdMachineId,
	BoxdPreviews,
	type ListeningPort,
	type PreviewCheck,
	type PreviewView,
} from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./preview.module.css";

const READ = ["preview", "attached", "name", "asleep"] as const;
const PREVIEW_ONLY = ["preview"] as const;

/** How often the panel looks again while nothing answers, and for how long after that first shows (see the file's head). */
export type Recheck = { readonly every: number; readonly for: number };
const RECHECK: Recheck = { every: 2_000, for: 30_000 };

/** The panel: see the file's head. */
export function PreviewPanel({ session, conversation }: SidePartProps<undefined>) {
	const { t } = useMessages(messages);
	const where = useConversationLocation(session, conversation);
	if (where.kind === "failed") return <Centered text={where.error} title={t("previewCantTitle")} />;
	if (where.kind !== "ready") return null;
	const machine = where.chosen?.machine;
	if (machine === undefined)
		return <Centered data="none" text={t("previewNoMachine")} title={t("previewCantTitle")} />;
	return <MachinePreview machine={machine} session={session} />;
}

/** The panel's state between renders: what the person is doing in it. */
type Asking =
	| { readonly kind: "attached"; readonly port: number }
	| { readonly kind: "switch"; readonly port: number }
	| { readonly kind: "change" }
	| { readonly kind: "public" }
	| undefined;

/** The preview of `machine` as the person sees it from `session`. */
export function MachinePreview({
	session,
	machine,
	recheck = RECHECK,
}: {
	readonly session: SessionId;
	readonly machine: MachineId;
	readonly recheck?: Recheck;
}) {
	const { t } = useMessages(messages);
	const hold = useHeld(BoxdPreviews, { workspace: session, machine: machine as string as BoxdMachineId }, READ);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const acting = useAction(held);
	const listing = useAction(held);
	const checking = useAction(held);
	const looking = useAction(held);
	const [port, setPort] = useState("");
	const [ports, setPorts] = useState<readonly ListeningPort[] | undefined>(undefined);
	const [path, setPath] = useState("/");
	const [typed, setTyped] = useState<string | undefined>(undefined);
	const [shown, setShown] = useState(0);
	const [loading, setLoading] = useState(false);
	const [asking, setAsking] = useState<Asking>(undefined);
	const [check, setCheck] = useState<PreviewCheck | undefined>(undefined);
	const [closed, setClosed] = useState(false);
	// A private preview's link (its key after `#`), from the server for this page only.
	const [link, setLink] = useState<string | undefined>(undefined);
	// The frame's gate said this browser keeps its cookie out of the frame.
	const [blocked, setBlocked] = useState(false);
	const [notice, setNotice] = useState<string | undefined>(undefined);
	// The person chose to type a port rather than take the one suggested.
	const [manual, setManual] = useState(false);
	const preview = held?.data.preview ?? null;
	// `null`: not known yet (the first status read is under way).
	const asleep = held === undefined ? null : held.data.asleep;
	const flush = useFlush();
	const listingWanted = held !== undefined && asleep === false && (preview === null || asking?.kind === "change");
	// The ports something listens on: read once when the start (or the port change) shows, never polled.
	// biome-ignore lint/correctness/useExhaustiveDependencies: once per showing of the form, not per render's objects.
	useEffect(() => {
		if (!listingWanted || held === undefined) return;
		listing.run(async (ctx) => {
			const found = await held.plain.ports(ctx);
			setPorts(found);
			// The first port the address can reach, picked unless the person typed one.
			const first = found.find((one) => !one.loopback && one.port !== held.data.preview?.port);
			if (first !== undefined) setPort((now) => (now === "" ? String(first.port) : now));
		});
	}, [listingWanted]);
	// A preview that shows (opened here, by the agents, or already open): checked once, so a stopped app says so.
	const openKey = preview === null ? undefined : `${preview.port} ${preview.at}`;
	// biome-ignore lint/correctness/useExhaustiveDependencies: once per preview shown (or woken), not per render's objects.
	useEffect(() => {
		// Only once the machine is known to be awake: a check wakes it, and the frame would meet boxd's check.
		if (openKey === undefined || held === undefined || asleep !== false) return;
		checking.run(async (ctx) => {
			setCheck(await held.plain.check(ctx));
			setLink(held.data.preview?.private === true ? await held.plain.link(ctx) : undefined);
		});
	}, [openKey, asleep, preview?.private]);
	// The gate's opener tells the page when the browser kept its cookie out of the frame.
	const origin = preview?.url;
	useEffect(() => {
		if (origin === undefined) return;
		const listen = (event: MessageEvent) => {
			if (event.origin === origin && (event.data as { boxdPi?: unknown } | null)?.boxdPi === "blocked")
				setBlocked(true);
		};
		window.addEventListener("message", listen);
		return () => window.removeEventListener("message", listen);
	}, [origin]);
	// Nothing answers: look again for a while (see the file's head). The window is per preview shown; a check's answer
	// for a preview no longer shown (closed, or another port) is dropped.
	const visible = usePageVisible();
	const shownKey = useRef(openKey);
	shownKey.current = openKey;
	const lookUntil = useRef<{ readonly key: string; readonly at: number } | undefined>(undefined);
	const lookAgain =
		openKey !== undefined &&
		preview !== null &&
		visible &&
		asking === undefined &&
		!blocked &&
		!checking.pending &&
		!acting.pending &&
		!looking.pending &&
		showsNothing({ preview, check, asleep });
	// biome-ignore lint/correctness/useExhaustiveDependencies: each answer (a new `check`) schedules the next look.
	useEffect(() => {
		if (!lookAgain || openKey === undefined || held === undefined) return;
		if (lookUntil.current?.key !== openKey) lookUntil.current = { key: openKey, at: Date.now() + recheck.for };
		if (lookUntil.current.at - Date.now() < recheck.every) return;
		const key = openKey;
		const timer = setTimeout(
			() =>
				looking.run(async (ctx) => {
					const found = await held.plain.check(ctx);
					if (shownKey.current === key) setCheck(found);
				}),
			recheck.every,
		);
		return () => clearTimeout(timer);
	}, [lookAgain, openKey, check]);
	if (hold.kind === "unavailable")
		return <Centered data="unavailable" text={hold.why ?? t("previewNotBoxd")} title={t("previewCantTitle")} />;
	if (hold.kind === "failed") return <Centered text={hold.error} title={t("previewCantTitle")} />;
	if (held === undefined) return null;
	const attached = held.data.attached;
	const name = held.data.name;
	const wanted = /^\d{1,5}$/.test(port.trim()) ? Number(port.trim()) : undefined;
	const valid = wanted !== undefined && wanted >= 1 && wanted <= 65535;
	const open = (at: number, confirmed: { attached: boolean; replace: boolean }) =>
		acting.run(async (ctx) => {
			await held.plain.open({ port: at, ...confirmed }, ctx);
			setAsking(undefined);
			setClosed(false);
			setPath("/");
			setTyped(undefined);
			setLoading(true);
			setShown((n) => n + 1);
		});
	const ask = (at: number) => {
		if (preview !== null && preview.port !== at) setAsking({ kind: "switch", port: at });
		else if (attached && preview === null) setAsking({ kind: "attached", port: at });
		else open(at, { attached, replace: false });
	};
	const load = () =>
		acting.run(async (ctx) => {
			if (typed !== undefined && preview !== null) setPath(pathOf(preview.url, typed));
			setTyped(undefined);
			await held.plain.wake(ctx);
			setCheck(await held.plain.check(ctx));
			if (preview?.private === true) setLink(await held.plain.link(ctx));
			setBlocked(false);
			setLoading(true);
			setShown((n) => n + 1);
		});
	const makePublic = (open: boolean) =>
		acting.run(async (ctx) => {
			await held.plain.setPublic({ public: open }, ctx);
			setAsking(undefined);
			setLink(open ? undefined : await held.plain.link(ctx));
			setBlocked(false);
			setShown((n) => n + 1);
		});
	const newLink = () =>
		acting.run(async (ctx) => {
			setLink(await held.plain.newLink(ctx));
			setNotice(t("previewNewLinkDone"));
			setTimeout(() => setNotice(undefined), 4000);
			setShown((n) => n + 1);
		});
	const changePort = (on: boolean) => {
		setPort("");
		setAsking(on ? { kind: "change" } : undefined);
	};
	const close = () =>
		acting.run(async (ctx) => {
			await held.plain.close(ctx);
			setCheck(undefined);
			setAsking(undefined);
			setClosed(true);
		});
	// The ports to pick: not the one previewed now.
	const shownPorts = (ports ?? []).filter((one) => one.port !== preview?.port);
	const portPicker = (action: string, cancel?: () => void) => (
		<>
			{shownPorts.length === 0 ? null : (
				<fieldset aria-label={t("previewListening")} className={styles.picks} data-boxd-preview-ports>
					{shownPorts.map((one) => (
						<button
							aria-pressed={wanted === one.port}
							className={styles.portPick}
							data-boxd-preview-port-pick={one.port}
							key={one.port}
							onClick={() => setPort(String(one.port))}
							type="button"
						>
							:{one.port}
							{one.loopback ? <small>{t("previewLoopbackOnly")}</small> : null}
						</button>
					))}
				</fieldset>
			)}
			<form
				className={styles.row}
				onSubmit={(event) => {
					event.preventDefault();
					if (valid && wanted !== undefined) ask(wanted);
				}}
			>
				<div className={styles.portField}>
					<Input
						aria-label={t("previewPort")}
						data-boxd-preview-port
						disabled={acting.pending}
						inputMode="numeric"
						onValueChange={(next: string) => setPort(next)}
						placeholder={t("previewPort")}
						value={port}
					/>
				</div>
				<Button
					data-boxd-preview-open
					disabled={acting.pending || !valid || (preview !== null && preview.port === wanted)}
					type="submit"
				>
					{acting.pending ? t("previewOpening") : action}
				</Button>
				{cancel === undefined ? null : (
					<Button hierarchy="secondary" onClick={cancel} type="button">
						{t("previewCancel")}
					</Button>
				)}
			</form>
		</>
	);
	const root = (children: ReactNode) => (
		<div
			className={styles.panel}
			ref={flush}
			data-boxd-preview
			data-boxd-preview-asleep-now={asleep ? "" : undefined}
			data-boxd-preview-attached={attached ? "" : undefined}
			data-boxd-preview-opened={preview === null ? undefined : ""}
			title={preview === null ? name : undefined}
		>
			{children}
		</div>
	);
	if (asking?.kind === "public")
		return root(
			<Centered data="ask-public" text={t("previewMakePublicText")} title={t("previewMakePublicTitle")}>
				<div className={styles.row}>
					<Button data-boxd-preview-confirm-public disabled={acting.pending} onClick={() => makePublic(true)}>
						{t("previewMakePublic")}
					</Button>
					<Button hierarchy="secondary" onClick={() => setAsking(undefined)}>
						{t("previewCancel")}
					</Button>
				</div>
				<ErrorLine text={acting.error} />
			</Centered>,
		);
	if (asking?.kind === "attached" || asking?.kind === "switch") {
		const confirmPort = String(asking.port);
		return root(
			<Centered
				data="ask"
				text={
					asking.kind === "attached"
						? t("previewAttachedConfirm", name, confirmPort)
						: t("previewSwitchConfirm", String(preview?.port), confirmPort)
				}
				title={asking.kind === "attached" ? t("previewAttachedTitle", name) : t("previewSwitchTitle", confirmPort)}
			>
				<p className={styles.muted}>{t("previewOpenLinkNote")}</p>
				<div className={styles.row}>
					<Button
						data-boxd-preview-confirm
						disabled={acting.pending}
						onClick={() =>
							open(
								asking.port,
								asking.kind === "attached" ? { attached: true, replace: false } : { attached, replace: true },
							)
						}
					>
						{asking.kind === "attached" ? t("previewConfirm") : t("previewSwitch")}
					</Button>
					<Button
						hierarchy="secondary"
						onClick={() => setAsking(preview === null ? undefined : { kind: "change" })}
					>
						{t("previewCancel")}
					</Button>
				</div>
				<ErrorLine text={acting.error} />
			</Centered>,
		);
	}
	if (preview === null) {
		const reachable = shownPorts.filter((one) => !one.loopback);
		const suggested = reachable.length === 1 && !manual ? reachable[0] : undefined;
		const after = (
			<>
				<p className={styles.muted} data-boxd-preview-open-note>
					{t("previewOpenLinkNote")}
				</p>
				{closed ? (
					<p className={styles.muted} data-boxd-preview-closed>
						{t("previewClosedNote")}
					</p>
				) : null}
				<ErrorLine text={acting.error} />
			</>
		);
		if (suggested !== undefined)
			return root(
				<Centered
					data="suggest"
					text={t("previewSuggestText")}
					title={t("previewSuggestTitle", String(suggested.port))}
				>
					<div className={styles.row}>
						<Button data-boxd-preview-open disabled={acting.pending} onClick={() => ask(suggested.port)}>
							{acting.pending ? t("previewOpening") : t("previewOpen")}
						</Button>
						<Button data-boxd-preview-manual hierarchy="tertiary" onClick={() => setManual(true)}>
							{t("previewAnotherPort")}
						</Button>
					</div>
					{after}
				</Centered>,
			);
		return root(
			<Centered data="start" text={t("previewStartText")} title={t("previewStartTitle")}>
				{portPicker(t("previewOpen"))}
				{after}
			</Centered>,
		);
	}
	const address = addressOf(preview.url, typed === undefined ? path : pathOf(preview.url, typed));
	// A private preview opens through its link (the key after `#`); none yet: nothing loads.
	const src = !preview.private ? address : link === undefined ? undefined : linkTo(link, path);
	const newTab = () => {
		if (src !== undefined) window.open(src, "_blank", "noopener,noreferrer");
	};
	const busy = loading || acting.pending || checking.pending || asleep === null;
	return root(
		<>
			<div aria-label={t("previewBar")} className={styles.bar} role="toolbar">
				<button
					aria-label={t("previewPortChip", String(preview.port))}
					className={styles.portChip}
					data-boxd-preview-port-button
					onClick={() => changePort(asking?.kind !== "change")}
					title={t("previewPortChip", String(preview.port))}
					type="button"
				>
					:{preview.port}
				</button>
				<input
					aria-label={t("previewPath")}
					className={styles.path}
					data-boxd-preview-path
					onChange={(event) => setTyped(event.currentTarget.value)}
					onFocus={(event) => event.currentTarget.select()}
					onKeyDown={(event) => {
						if (event.key === "Enter") load();
						if (event.key === "Escape") setTyped(undefined);
					}}
					spellCheck={false}
					title={address}
					value={typed ?? pathOnly(path)}
				/>
				{preview.private ? (
					<PrivateChip
						disabled={acting.pending || link === undefined}
						link={link}
						onMakePublic={() => setAsking({ kind: "public" })}
						onNewLink={newLink}
					/>
				) : (
					<LinkChip signIn={preview.signIn} url={preview.url} />
				)}
				<ToolButton
					data="data-boxd-preview-reload"
					disabled={acting.pending}
					icon={RefreshIcon}
					label={t("previewReload")}
					onClick={load}
				/>
				<ToolButton
					data="data-boxd-preview-new-tab"
					disabled={src === undefined}
					href={preview.private ? undefined : address}
					icon={OpenInNewIcon}
					label={t("previewNewTab")}
					onClick={newTab}
				/>
				<MoreMenu
					onChangePort={() => changePort(true)}
					onClose={close}
					onMakePrivate={preview.private || preview.signIn ? undefined : () => makePublic(false)}
					url={preview.private ? link : preview.url}
				/>
				{busy ? <div className={styles.progress} data-boxd-preview-loading /> : null}
			</div>
			{preview.askPublic ? (
				<output className={styles.notice} data-boxd-preview-ask-public>
					<span>{t("previewAskPublicText")}</span>
					<Button
						data-boxd-preview-accept-public
						density="compact"
						disabled={acting.pending}
						onClick={() => makePublic(true)}
					>
						{t("previewMakePublic")}
					</Button>
					<Button
						data-boxd-preview-keep-private
						density="compact"
						disabled={acting.pending}
						hierarchy="secondary"
						onClick={() => makePublic(false)}
					>
						{t("previewKeepPrivate")}
					</Button>
				</output>
			) : null}
			{notice === undefined ? null : (
				<output className={styles.notice} data-boxd-preview-notice>
					{notice}
				</output>
			)}
			<OpenBody
				asking={asking?.kind === "change"}
				asleep={asleep}
				blocked={blocked}
				busy={acting.pending}
				check={check}
				error={acting.error ?? checking.error}
				onLoaded={() => setLoading(false)}
				onNewTab={newTab}
				onTryAgain={load}
				picker={portPicker(t("previewSwitch"), () => changePort(false))}
				preview={preview}
				shown={shown}
				src={src}
			/>
		</>,
	);
}

/** What fills the pane under the bar: the app, or what shows in its place. */
function OpenBody(props: {
	readonly preview: PreviewView;
	readonly check: PreviewCheck | undefined;
	readonly asleep: boolean | null;
	readonly asking: boolean;
	readonly busy: boolean;
	readonly error: string | undefined;
	readonly picker: ReactNode;
	/** What the frame loads; none: nothing yet (a private preview's link is on its way). */
	readonly src: string | undefined;
	readonly blocked: boolean;
	readonly shown: number;
	readonly onLoaded: () => void;
	readonly onTryAgain: () => void;
	readonly onNewTab: () => void;
}) {
	const { t } = useMessages(messages);
	const { preview, check } = props;
	const port = String(preview.port);
	const framed = framesApp(props);
	const { onLoaded } = props;
	// A state shown in the app's place loads nothing: the load line goes.
	useEffect(() => {
		if (!framed) onLoaded();
	}, [framed, onLoaded]);
	const retry = (
		<div className={styles.row}>
			<Button data-boxd-preview-try-again disabled={props.busy} onClick={props.onTryAgain}>
				{t("previewTryAgain")}
			</Button>
		</div>
	);
	if (props.asking)
		return (
			<Centered data="change" text={t("previewChangeText")} title={t("previewChangeTitle")}>
				{props.picker}
				<p className={styles.muted}>{t("previewOpenLinkNote")}</p>
			</Centered>
		);
	if (props.asleep === null)
		// Not known yet whether the machine sleeps: nothing loads, so boxd's browser check can't show here.
		return <div className={styles.frame} data-boxd-preview-waiting />;
	if (props.asleep || check?.answer?.challenge === true)
		return (
			<Centered data="asleep" text={t("previewAsleepText")} title={t("previewAsleepTitle")}>
				<div className={styles.row}>
					<Button data-boxd-preview-wake disabled={props.busy} onClick={props.onTryAgain}>
						{props.busy ? t("previewWaking") : t("previewWake")}
					</Button>
				</div>
				<ErrorLine text={props.error} />
			</Centered>
		);
	if (preview.signIn)
		return (
			<Centered data="sign-in" text={t("previewSignInText")} title={t("previewSignInTitle")}>
				<div className={styles.row}>
					<Button onClick={props.onNewTab}>{t("previewNewTab")}</Button>
				</div>
			</Centered>
		);
	if (props.blocked)
		return (
			<Centered data="blocked" text={t("previewBlockedText")} title={t("previewBlockedTitle")}>
				<div className={styles.row}>
					<Button data-boxd-preview-blocked-tab onClick={props.onNewTab}>
						{t("previewNewTab")}
					</Button>
				</div>
			</Centered>
		);
	// The gate reaches an app on 127.0.0.1; only an open link can't.
	if (check?.listening === "loopback" && !preview.private) {
		const command = `npx vite --host 0.0.0.0 --port ${port}`;
		return (
			<Centered data="loopback" text={t("previewLoopbackText", port)} title={t("previewLoopbackTitle")}>
				<div className={styles.command}>
					<code data-boxd-preview-command>{command}</code>
					<CopyButton
						aria-label={t("previewCopyCommand")}
						copiedLabel={t("previewCopied")}
						density="compact"
						errorLabel={t("previewCopyFailed")}
						hierarchy="tertiary"
						value={command}
					/>
				</div>
				{retry}
			</Centered>
		);
	}
	if (check?.listening === "no" || check?.answer?.status === 502)
		return (
			<Centered data="nothing" text={t("previewNothingText")} title={t("previewNothingTitle", port)}>
				{retry}
				<ErrorLine text={props.error} />
			</Centered>
		);
	if (check !== undefined && check.answer === null)
		return (
			<Centered data="unreachable" text={check.details} title={t("previewUnreachableTitle")}>
				{retry}
			</Centered>
		);
	if (check?.answer?.framable === false)
		return (
			<Centered data="no-frame" text={t("previewNoFrameText")} title={t("previewNoFrameTitle")}>
				<div className={styles.row}>
					<Button onClick={props.onNewTab}>{t("previewNewTab")}</Button>
				</div>
			</Centered>
		);
	return (
		<>
			{props.error === undefined ? null : (
				<div className={styles.column}>
					<ErrorLine text={props.error} />
				</div>
			)}
			{props.src === undefined ? (
				<div className={styles.frame} data-boxd-preview-waiting />
			) : (
				<iframe
					className={styles.frame}
					data-boxd-preview-frame
					key={`${props.shown} ${props.src}`}
					onLoad={props.onLoaded}
					// The app's own origin (a boxd address), never Pi's: its scripts, forms and popups work as in a tab.
					sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"
					src={props.src}
					title={preview.name === "" ? preview.url : preview.name}
				/>
			)}
		</>
	);
}

/** The link's chip: a globe and "Public" (a lock and "Sign-in" behind boxd's sign-in); a click copies the link. */
function LinkChip({ url, signIn }: { readonly url: string; readonly signIn: boolean }) {
	const { t } = useMessages(messages);
	const [copied, setCopied] = useState<"yes" | "no" | undefined>(undefined);
	const label = signIn ? t("previewSignInTip") : t("previewPublicTip");
	const copy = () => {
		navigator.clipboard.writeText(url).then(
			() => setCopied("yes"),
			() => setCopied("no"),
		);
		setTimeout(() => setCopied(undefined), 1500);
	};
	const Icon = signIn ? LockIcon : PublicIcon;
	const word =
		copied === "yes"
			? t("previewCopied")
			: copied === "no"
				? t("previewCopyFailed")
				: signIn
					? t("previewSignInChip")
					: t("previewPublic");
	return (
		<Tip label={label}>
			<button aria-label={label} className={styles.chip} data-boxd-preview-public onClick={copy} type="button">
				<Icon />
				<span aria-live="polite" className={styles.chipText}>
					{word}
				</span>
			</button>
		</Tip>
	);
}

/** A private preview's chip: a lock and "Private"; its menu copies the private link, makes a new one, or makes it public. */
function PrivateChip(props: {
	readonly link: string | undefined;
	readonly disabled: boolean;
	readonly onNewLink: () => void;
	readonly onMakePublic: () => void;
}) {
	const { t } = useMessages(messages);
	const popup = usePopup();
	const [copied, setCopied] = useState<"yes" | "no" | undefined>(undefined);
	const { link } = props;
	const copy = (text: string) => {
		navigator.clipboard.writeText(text).then(
			() => setCopied("yes"),
			() => setCopied("no"),
		);
		setTimeout(() => setCopied(undefined), 1500);
	};
	return (
		<Menu.Root popup={popup}>
			<Tip label={t("previewPrivateTip")}>
				<Menu.Trigger
					render={
						<button
							aria-label={t("previewPrivateTip")}
							className={styles.chip}
							data-boxd-preview-private=""
							type="button"
						/>
					}
				>
					<LockIcon />
					<span aria-live="polite" className={styles.chipText}>
						{copied === "yes"
							? t("previewCopied")
							: copied === "no"
								? t("previewCopyFailed")
								: t("previewPrivateChip")}
					</span>
				</Menu.Trigger>
			</Tip>
			<Menu.Portal>
				<Menu.Positioner align="end" sideOffset={4}>
					<Menu.Popup data-boxd-preview-private-menu="">
						<Menu.Item
							data-boxd-preview-copy-private=""
							disabled={props.disabled || link === undefined}
							onClick={() => {
								if (link !== undefined) copy(link);
							}}
						>
							<span className={styles.menuItem}>
								{t("previewCopyPrivateLink")}
								<small className={styles.muted}>{t("previewPrivateLinkNote")}</small>
							</span>
						</Menu.Item>
						<Menu.Item data-boxd-preview-new-link="" disabled={props.disabled} onClick={props.onNewLink}>
							{t("previewNewLink")}
						</Menu.Item>
						<Menu.Item data-boxd-preview-make-public="" onClick={props.onMakePublic}>
							{t("previewMakePublic")}
						</Menu.Item>
					</Menu.Popup>
				</Menu.Positioner>
			</Menu.Portal>
		</Menu.Root>
	);
}

/** Whether the pane under the bar shows "Nothing answers on port N" (`OpenBody`'s order, the person asking nothing). */
function showsNothing(props: {
	readonly preview: PreviewView;
	readonly check: PreviewCheck | undefined;
	readonly asleep: boolean | null;
}): boolean {
	const { check } = props;
	if (check === undefined || props.asleep !== false || check.answer?.challenge === true || props.preview.signIn)
		return false;
	if (check.listening === "loopback" && !props.preview.private) return false;
	return check.listening === "no" || check.answer?.status === 502;
}

/** Whether the page is visible (not a background tab or a minimised window). */
function usePageVisible(): boolean {
	const [visible, setVisible] = useState(() => document.visibilityState !== "hidden");
	useEffect(() => {
		const changed = () => setVisible(document.visibilityState !== "hidden");
		document.addEventListener("visibilitychange", changed);
		return () => document.removeEventListener("visibilitychange", changed);
	}, []);
	return visible;
}

/** Whether the pane under the bar shows the app (else a state in its place). */
function framesApp(props: {
	readonly preview: PreviewView;
	readonly check: PreviewCheck | undefined;
	readonly asleep: boolean | null;
	readonly asking: boolean;
	readonly blocked: boolean;
}): boolean {
	const { check } = props;
	if (props.asking || props.blocked || props.asleep !== false || props.preview.signIn) return false;
	if (check === undefined) return true;
	if ((check.listening === "loopback" && !props.preview.private) || check.listening === "no" || check.answer === null)
		return false;
	return check.answer.status !== 502 && !check.answer.challenge && check.answer.framable;
}

/** One centred column in the empty pane: a headline, a sentence, then its controls. */
function Centered(props: {
	readonly title: string;
	readonly text?: string;
	readonly data?: string;
	readonly children?: ReactNode;
}) {
	return (
		<div className={styles.center} data-boxd-preview-state={props.data ?? ""}>
			<div className={styles.column}>
				<div className={styles.head}>
					<h2 className={styles.title}>{props.title}</h2>
					{props.text === undefined ? null : <p className={styles.text}>{props.text}</p>}
				</div>
				{props.children}
			</div>
		</div>
	);
}

/** The bar's "…" menu: Copy link (a private preview's private link), Make private (a public one), Change port, Close. */
function MoreMenu(props: {
	readonly url: string | undefined;
	readonly onChangePort: () => void;
	readonly onClose: () => void;
	readonly onMakePrivate: (() => void) | undefined;
}) {
	const { t } = useMessages(messages);
	const popup = usePopup();
	const copying = useAction();
	return (
		<Menu.Root popup={popup}>
			<Tip label={t("previewMore")}>
				<Menu.Trigger
					render={<IconButton aria-label={t("previewMore")} data-boxd-preview-more="" hierarchy="tertiary" />}
				>
					<MoreHorizIcon />
				</Menu.Trigger>
			</Tip>
			<Menu.Portal>
				<Menu.Positioner align="end" sideOffset={4}>
					<Menu.Popup data-boxd-preview-menu="">
						<Menu.Item
							data-boxd-preview-copy-link=""
							disabled={props.url === undefined}
							onClick={() => {
								const { url } = props;
								if (url !== undefined) copying.run(() => navigator.clipboard.writeText(url));
							}}
						>
							{t("previewCopyLink")}
						</Menu.Item>
						{props.onMakePrivate === undefined ? null : (
							<Menu.Item data-boxd-preview-make-private="" onClick={props.onMakePrivate}>
								{t("previewMakePrivate")}
							</Menu.Item>
						)}
						<Menu.Item data-boxd-preview-change-port="" onClick={props.onChangePort}>
							{t("previewChangePort")}
						</Menu.Item>
						<Menu.Item data-boxd-preview-close="" onClick={props.onClose}>
							{t("previewClose")}
						</Menu.Item>
					</Menu.Popup>
				</Menu.Positioner>
			</Menu.Portal>
		</Menu.Root>
	);
}

/** A bar icon button: Elanor's ghost icon button, named by `label`, which its tooltip shows too. */
function ToolButton(props: {
	readonly label: string;
	readonly icon: ComponentType;
	readonly onClick: () => void;
	readonly disabled?: boolean;
	readonly href?: string;
	readonly data: `data-${string}`;
}) {
	const Icon = props.icon;
	return (
		<Tip label={props.label}>
			<IconButton
				aria-label={props.label}
				data-href={props.href}
				disabled={props.disabled}
				hierarchy="tertiary"
				onClick={props.onClick}
				{...{ [props.data]: "" }}
			>
				<Icon />
			</IconButton>
		</Tip>
	);
}

/** A tooltip of `label` around one control. */
function Tip({ label, children }: { readonly label: string; readonly children: ReactNode }) {
	return (
		<Tooltip.Root>
			<Tooltip.Trigger render={children as never} />
			<Tooltip.Portal>
				<Tooltip.Positioner>
					<Tooltip.Popup>{label}</Tooltip.Popup>
				</Tooltip.Positioner>
			</Tooltip.Portal>
		</Tooltip.Root>
	);
}

/** The panel's tab name: the preview's name, else its port (`:5173`); none without a preview. */
export function PreviewTabName({ session, onName }: SideTabNameProps<undefined>) {
	const where = useConversationLocation(session, undefined);
	const machine = where.kind === "ready" ? where.chosen?.machine : undefined;
	return machine === undefined ? null : <TabNameOf machine={machine} onName={onName} session={session} />;
}

export function TabNameOf(props: {
	readonly session: SessionId;
	readonly machine: MachineId;
	readonly onName: (name: string | undefined) => void;
}) {
	const hold = useHeld(
		BoxdPreviews,
		{ workspace: props.session, machine: props.machine as string as BoxdMachineId },
		PREVIEW_ONLY,
	);
	const preview = hold.kind === "ready" ? hold.held.data.preview : null;
	const name = preview === null ? undefined : tabNameOf(preview);
	const { onName } = props;
	useEffect(() => {
		onName(name);
	}, [name, onName]);
	return null;
}

/**
 * Shows the panel beside the chat when the session's agents open a preview of the machine the conversation works on
 * (one they open after the session's view showed: an old one isn't shown again).
 */
export function PreviewOpener({ session, conversation, open }: SideCommandsProps<undefined>) {
	const where = useConversationLocation(session, conversation);
	const machine = where.kind === "ready" ? where.chosen?.machine : undefined;
	return machine === undefined ? null : <OpenerOf machine={machine} open={open} session={session} />;
}

export function OpenerOf(props: {
	readonly session: SessionId;
	readonly machine: MachineId;
	readonly open: SideCommandsProps<undefined>["open"];
}) {
	const hold = useHeld(
		BoxdPreviews,
		{ workspace: props.session, machine: props.machine as string as BoxdMachineId },
		PREVIEW_ONLY,
	);
	const preview = hold.kind === "ready" ? hold.held.data.preview : null;
	const since = useRef(Date.now());
	const seen = useRef<string | undefined>(undefined);
	const key = preview !== null && preview.opened.kind === "agent" ? `${preview.port} ${preview.at}` : undefined;
	const fresh = preview !== null && preview.at >= since.current - 5_000;
	const { open } = props;
	useEffect(() => {
		if (key === undefined || !fresh || seen.current === key) return;
		seen.current = key;
		open(undefined);
	}, [key, fresh, open]);
	return null;
}

/**
 * A ref that makes its element flush with its parent's edges: the session's area pads each view, and the preview's bar
 * and app belong edge to edge (as a browser's). Measured, so a phone's other padding is cancelled too.
 */
function useFlush() {
	const ref = useRef<HTMLDivElement | null>(null);
	useLayoutEffect(() => {
		const element = ref.current;
		const parent = element?.parentElement;
		if (element === null || element === undefined || parent === null || parent === undefined) return;
		const pad = getComputedStyle(parent);
		element.style.margin = `-${pad.paddingTop} -${pad.paddingRight} -${pad.paddingBottom} -${pad.paddingLeft}`;
		element.style.blockSize = `calc(100% + ${pad.paddingTop} + ${pad.paddingBottom})`;
	});
	return ref;
}

/**
 * A preview's tab name: the name its opener gave, else the app's page title, else its port (`:5173`). A name that only
 * restates the title as a slug (`two-worlds` for "Two worlds") gives way to the title, which reads better.
 */
export function tabNameOf(preview: Pick<PreviewView, "name" | "title" | "port">): string {
	const words = (text: string) =>
		text
			.toLowerCase()
			.replace(/[-_.\s]+/g, " ")
			.trim();
	if (preview.name !== "" && (preview.title === "" || words(preview.name) !== words(preview.title)))
		return preview.name;
	return preview.title || preview.name || `:${preview.port}`;
}

/** The address of `path` at `url`: a path without its leading slash gets one. */
export function addressOf(url: string, path: string): string {
	return `${url}${pathOnly(path)}`;
}

/** A private link that opens `path` (the gate's opener goes on there): `?to=` before the key's `#`. */
export function linkTo(link: string, path: string): string {
	const at = link.indexOf("#");
	const to = pathOnly(path);
	if (at < 0 || to === "/") return link;
	return `${link.slice(0, at)}?to=${encodeURIComponent(to)}${link.slice(at)}`;
}

/** `path` with its leading slash. */
function pathOnly(path: string): string {
	const trimmed = path.trim();
	return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

/** The path a person typed in the path field: what follows the preview's address (its origin can't change). */
export function pathOf(url: string, typed: string): string {
	const text = typed.trim();
	if (text.startsWith(url)) return text.slice(url.length) || "/";
	try {
		const parsed = new URL(text);
		return `${parsed.pathname}${parsed.search}${parsed.hash}`;
	} catch {
		return pathOnly(text);
	}
}
