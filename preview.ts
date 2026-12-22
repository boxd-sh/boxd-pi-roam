// A machine's live preview: an app listening on a port of the machine, reached at the machine's main address
// (`https://<machine>.<zone>`). One port at a time per machine, as a machine has one main address. Closing puts the
// route back as it was before the first preview (a port, or `auto`: the one boxd finds). Pi never creates a named
// address (it would get a certificate of its own carrying the machine's name) and never changes whether boxd asks
// visitors to sign in.
//
// A preview is private by default: the address points at the preview's gate (`gate.ts`), which lets a request through
// to the app on the machine's loopback only with the preview's key. The key is 256 random bits, made here for each
// preview opened and kept in the server's memory only (a new one after a restart, or with New link); the gate gets its
// SHA-256. A person opens the app in the Preview panel or with the private link. Pi never gives an agent the key (no tool
// answer, transcript or command holds it); agents on the machine itself run as its user, with sudo, so the gate guards
// the address from the internet, not the machine from its agents. Public:
// the address points at the app's port, an open link, as a person chose (an agent's `public` only asks them, in the
// panel). A machine Pi didn't make (attached) opens a preview only after a person confirmed it. An address behind boxd's
// sign-in gets no gate: boxd's sign-in guards it.

import { invalid, type MessageData } from "@earendil-works/pi-roam/v1";
import type { BoxdApi } from "./boxd-api.ts";
import type { PreviewBy, PreviewCheck, PreviewView } from "./contract.ts";
import { ensureGate, GATE_COOKIE, GATE_PORT, keyHash, newKey, privateLink, stopGate } from "./gate.ts";
import { messages } from "./messages.ts";
import type { StoredPreview } from "./store.ts";

/** A stored preview. */
export type Preview = NonNullable<StoredPreview["preview"]>;

/** What opening, closing and checking work with: the machine at boxd, its stored preview, its wake. */
export type PreviewParts = {
	readonly api: BoxdApi;
	/** The machine's boxd id. */
	readonly id: string;
	/** Whether the machine was attached (Pi didn't make it). */
	readonly attached: boolean;
	read(): Promise<Preview | null>;
	write(preview: Preview | null): Promise<void>;
	/** Wakes or starts the machine and waits until it runs. */
	wake(): Promise<unknown>;
	/** The private preview's key, in the server's memory only (none: not made since the server started). */
	readonly keys: PreviewKeys;
};

/** A machine's preview key in the server's memory. */
export type PreviewKeys = { get(): string | undefined; set(key: string | undefined): void };

/** Opening a preview of `port`. */
export type PreviewOpen = {
	readonly port: number;
	/**
	 * Whether the opener asked for an open link: a person's `true` makes it public, an agent's asks the person in the
	 * panel (it opens private); `false` makes it private; none keeps the port's preview as it is, or opens it private.
	 */
	readonly public: boolean | undefined;
	readonly by: PreviewBy;
	/** A person confirmed changing an attached machine's address (the Preview panel's question). */
	readonly attached: boolean;
	/** A person confirmed moving the preview from the port previewed now to `port`. */
	readonly replace: boolean;
	/** Its name, if the opener gave one (an agent's tool); kept when the same port is opened again without one. */
	readonly name?: string;
};

/** The id of a machine's one forward in Pi's port forwards: its main address. */
export const MAIN_FORWARD = "main";

/** A refusal in plain words, for the caller (a person reads it; an agent's tool answers it). */
function refuse(key: Parameters<typeof messages.message>[0], text: string, ...args: string[]): Error {
	return invalid("args", `boxd: ${text}`, {
		message: (messages.message as (key: string, ...args: string[]) => MessageData)(key, ...args),
	});
}

/**
 * Opens a preview of `request.port` (see the file's head): refused on an attached machine unless a person confirmed it,
 * on a port other than the one previewed unless a person confirmed the switch, and as an open link on a port that
 * listens on 127.0.0.1 alone (the gate reaches it there, the address can't). The machine is woken first. The route
 * before the first preview is stored before the route changes, so a close always finds it.
 */
export async function openPreview(parts: PreviewParts, request: PreviewOpen): Promise<Preview> {
	const { api, id } = parts;
	if (parts.attached && !request.attached) {
		if (request.by.kind === "agent")
			throw refuse(
				"previewAttachedAgent",
				"this machine was attached (Pi didn't make it): a person opens its preview, from the session's Preview panel; ask them to",
			);
		throw refuse(
			"previewAttachedAsk",
			"this machine was attached: open its preview from the session's Preview panel, which asks first",
		);
	}
	await parts.wake();
	const route = await api.route(id);
	const now = await parts.read();
	if (now !== null && now.port !== request.port && !request.replace)
		throw refuse(
			"previewOtherPort",
			`port ${now.port} is previewed, and a machine previews one port at a time: close that preview first`,
			String(now.port),
		);
	const same = now !== null && now.port === request.port ? now : null;
	if (route.signIn && request.public === true)
		throw refuse(
			"previewSignIn",
			"the machine's address asks for a boxd sign-in, which Pi never changes: open the preview without public",
		);
	const person = request.by.kind === "person";
	// Public only as a person says, or as it is on this port already; an agent's `public` asks the person.
	const open =
		!route.signIn &&
		(request.public === true
			? person || (same !== null && !same.private)
			: request.public === undefined && same !== null && !same.private);
	const gated = !route.signIn && !open;
	if (gated && request.port === GATE_PORT)
		throw refuse(
			"previewGatePort",
			`port ${GATE_PORT} is the preview's own: start the app on another port`,
			String(GATE_PORT),
		);
	if (!gated) {
		const listening = await listeningOf(api, id, request.port);
		if (listening === "loopback")
			throw refuse(
				"previewLoopback",
				`port ${request.port} listens on 127.0.0.1 only, which the machine's address can't reach: start the app on 0.0.0.0 (Vite: --host 0.0.0.0, and server.allowedHosts: [".boxd.sh"]), then open again`,
				String(request.port),
			);
	}
	const preview: Preview = {
		port: request.port,
		before: now?.before ?? (route.auto ? "auto" : route.port),
		domain: route.domain,
		signIn: route.signIn,
		opened: same?.opened ?? request.by,
		name: request.name ?? same?.name ?? "",
		title: same?.title ?? "",
		at: same?.at ?? Date.now(),
		private: gated,
		askPublic:
			gated && ((request.public === true && !person) || (request.public === undefined && same?.askPublic === true)),
	};
	// The same private preview keeps its key; any other gets a new one.
	const key = !gated ? undefined : same?.private === true ? (parts.keys.get() ?? newKey()) : newKey();
	// The gate first: one that can't start (no Node.js, no sudo) leaves the address and the record as they were.
	if (key !== undefined) {
		try {
			await ensureGate(api, id, { port: request.port, domain: route.domain, hash: keyHash(key) });
		} catch (error) {
			if (now?.private !== true) await stopGate(api, id).catch(() => undefined);
			throw error;
		}
	}
	await parts.write(preview);
	if (key !== undefined) parts.keys.set(key);
	try {
		const target = key === undefined ? request.port : GATE_PORT;
		if (route.auto || route.port !== target) await api.setRoutePort(id, target);
	} catch (error) {
		// Only a definite refusal left the address as it was. A call cut off (no answer in time, boxd unreachable) may
		// still land at boxd: the preview stays recorded, so a close puts the address back, and the panel's check points
		// a private one's address at the gate again (`keyOf`).
		if (!mayHaveLanded(error)) {
			await parts.write(now);
			// A gate started for this open alone has nothing to guard.
			if (key !== undefined && now?.private !== true) await stopGate(api, id).catch(() => undefined);
		}
		throw error;
	}
	// The address no longer reaches a gate of a private preview before: stopping it only tidies the machine.
	if (key === undefined && now?.private === true) await stopGate(api, id).catch(() => undefined);
	return preview;
}

/**
 * Makes the machine's preview public (the address at the app's port: an open link, refused for an app on 127.0.0.1
 * alone) or private (the address at the gate, with a new key). A person's choice, in the panel or Pi's Settings. The
 * address changes before the record does; when that change may have landed but no answer came, the record says the
 * less private of the two, so the panel never shows Private over an open link. Asking again for what the record says
 * points the address that way again.
 */
export async function setPreviewPublic(parts: PreviewParts, open: boolean): Promise<Preview> {
	const { api, id } = parts;
	const now = await parts.read();
	if (now === null) throw refuse("previewUnavailable", "the machine has no preview open");
	if (now.signIn)
		throw refuse(
			"previewPrivate",
			"Pi never changes the address's sign-in, so it can't make this preview public or private",
		);
	await parts.wake();
	const answered = { ...now, askPublic: false };
	if (open === !now.private) {
		const route = await api.route(id);
		const target = open ? now.port : GATE_PORT;
		if (route.auto || route.port !== target) await api.setRoutePort(id, target);
		if (now.askPublic) await parts.write(answered);
		return answered;
	}
	if (open) {
		if ((await listeningOf(api, id, now.port)) === "loopback")
			throw refuse(
				"previewLoopback",
				`port ${now.port} listens on 127.0.0.1 only, which the machine's address can't reach: start the app on 0.0.0.0, then make it public`,
				String(now.port),
			);
		const next = { ...answered, private: false };
		try {
			await api.setRoutePort(id, now.port);
		} catch (error) {
			if (mayHaveLanded(error)) await parts.write(next);
			throw error;
		}
		await parts.write(next);
		await stopGate(api, id).catch(() => undefined);
		return next;
	}
	// The gate set to a new key first; the record turns private only once the address points at it.
	const key = await rekey(parts, now);
	const next = { ...answered, private: true };
	try {
		await api.setRoutePort(id, GATE_PORT);
	} catch (error) {
		// Still public: the gate guards nothing. One whose address change may have landed waits for the next try.
		if (!mayHaveLanded(error)) {
			parts.keys.set(undefined);
			await stopGate(api, id).catch(() => undefined);
		}
		throw error;
	}
	await parts.write(next);
	parts.keys.set(key);
	return next;
}

/** Gives private preview `preview` a new key, and the gate its SHA-256: the old link and cookies stop working. */
export async function rekey(parts: PreviewParts, preview: Preview): Promise<string> {
	const key = newKey();
	await ensureGate(parts.api, parts.id, { port: preview.port, domain: preview.domain, hash: keyHash(key) });
	parts.keys.set(key);
	return key;
}

/**
 * The key of private preview `preview`, its gate checked (in place, running, set to it) and the address pointed at it:
 * after a reboot, a restore, a server restart (a new key then) or an address change that may not have landed, the
 * link from the panel works again. Run in the machine's preview turn: it changes the machine.
 */
export async function keyOf(parts: PreviewParts, preview: Preview): Promise<string> {
	const now = parts.keys.get();
	const key = now ?? (await rekey(parts, preview));
	if (now !== undefined)
		await ensureGate(parts.api, parts.id, { port: preview.port, domain: preview.domain, hash: keyHash(key) });
	const route = await parts.api.route(parts.id);
	if (route.auto || route.port !== GATE_PORT) await parts.api.setRoutePort(parts.id, GATE_PORT);
	return key;
}

/** The private link of the machine's preview (with a new key when `fresh`); refused for one that isn't private. */
export async function linkOf(parts: PreviewParts, fresh: boolean): Promise<string> {
	const now = await parts.read();
	if (now === null || !now.private) throw refuse("previewNotPrivate", "the machine has no private preview open");
	await parts.wake();
	return privateLink(now.domain, fresh ? await rekey(parts, now) : await keyOf(parts, now));
}

/** Whether a failed boxd call may still have been applied (cut off, unreachable, unknown), rather than refused. */
export function mayHaveLanded(error: unknown): boolean {
	const code = (error as { code?: unknown } | null)?.code;
	return code === "timedOut" || code === "unreachable" || code === "unknown" || code === undefined;
}

/**
 * Closes the machine's preview: its address back to what it reached before the first preview, then the preview
 * forgotten. A machine gone at boxd has no address to put back. Nothing happens when there is no preview.
 */
export async function closePreview(
	parts: Pick<PreviewParts, "api" | "id" | "read" | "write" | "keys">,
	log: (text: string) => void = () => undefined,
): Promise<void> {
	const now = await parts.read();
	if (now === null) return;
	// An address that goes back to the gate's port (a copy kept closed) must find no gate there: the gate goes first,
	// and the close fails, the preview kept, while it can't.
	const backToGate = now.private && now.before === GATE_PORT;
	if (backToGate) await stopGate(parts.api, parts.id);
	try {
		await parts.api.setRoutePort(parts.id, now.before);
	} catch (error) {
		const code = (error as { code?: unknown } | null)?.code;
		if (code !== "notFound" && code !== "machineGone") throw error;
		await parts.write(null);
		parts.keys.set(undefined);
		return;
	}
	parts.keys.set(undefined);
	await parts.write(null);
	// The address no longer reaches the gate and the key is gone: stopping it only tidies the machine.
	if (now.private && !backToGate)
		await stopGate(parts.api, parts.id).catch((error: unknown) =>
			log(`boxd: stopping the preview's gate failed: ${String(error)}`),
		);
}

/** `preview` as pages see it. */
export function previewView(preview: Preview): PreviewView {
	return {
		port: preview.port,
		url: urlOf(preview),
		signIn: preview.signIn,
		private: preview.private,
		askPublic: preview.askPublic,
		opened: preview.opened,
		name: preview.name,
		title: preview.title,
		at: preview.at,
	};
}

/** A preview's address. */
export function urlOf(preview: Pick<Preview, "domain">): string {
	return `https://${preview.domain}`;
}

/** What answers the address: `fetch` with a manual redirect, a time limit, and a private preview's cookie. */
export type Fetcher = (
	url: string,
	init: { redirect: "manual"; signal: AbortSignal; headers?: Record<string, string> },
) => Promise<Response>;

/** How long a check waits for the address. */
const CHECK_MS = 15_000;

/**
 * Checks a preview (see `PreviewCheck`): what listens on its port on the machine, and what its address answers (the
 * machine is woken first, so boxd's bot check, which guards waking it, isn't what answers). A private preview is asked
 * with `key`, its gate put right by the caller first (`keyOf`).
 */
export async function checkPreview(
	parts: PreviewParts,
	preview: Preview,
	fetcher: Fetcher,
	key: string | undefined,
): Promise<PreviewCheck> {
	await parts.wake();
	const listening = await listeningOf(parts.api, parts.id, preview.port).catch(() => "unknown" as const);
	try {
		// A private preview passed with its key, as the panel's frame passes it.
		const headers = key === undefined ? undefined : { cookie: `${GATE_COOKIE}=${key}` };
		const response = await fetcher(urlOf(preview), {
			redirect: "manual",
			signal: AbortSignal.timeout(CHECK_MS),
			...(headers === undefined ? {} : { headers }),
		});
		const title = response.status === 200 ? titleIn(await headOf(response)) : "";
		const signIn =
			response.status >= 300 &&
			response.status < 400 &&
			/proxy-auth|sign-?in|login/i.test(response.headers.get("location") ?? "");
		return {
			listening,
			answer: {
				status: response.status,
				framable: framable(response.headers),
				signIn,
				challenge: challenged(response),
				title,
			},
			details: "",
		};
	} catch (error) {
		return { listening, answer: null, details: error instanceof Error ? error.message : String(error) };
	}
}

/** The first 64 KiB of an answer's body as text (a page's head), the rest left unread. */
async function headOf(response: Response): Promise<string> {
	const reader = response.body?.getReader();
	if (reader === undefined) return "";
	const parts: Uint8Array[] = [];
	let size = 0;
	while (size < 65_536) {
		const { value, done } = await reader.read();
		if (done || value === undefined) break;
		parts.push(value);
		size += value.length;
	}
	await reader.cancel().catch(() => undefined);
	return new TextDecoder().decode(Buffer.concat(parts)).slice(0, 65_536);
}

/** A page's `<title>`, its spaces folded and cut to 40 characters; `""` without one. */
export function titleIn(html: string): string {
	const raw = /<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1] ?? "";
	const text = raw
		.replace(/&amp;/g, "&")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/\s+/g, " ")
		.trim();
	return text.length > 40 ? `${text.slice(0, 39)}…` : text;
}

/** Whether an answer's headers let another site's page show it in a frame. */
export function framable(headers: Headers): boolean {
	const options = (headers.get("x-frame-options") ?? "").trim().toLowerCase();
	if (options === "deny" || options === "sameorigin") return false;
	const ancestors = /(?:^|;)\s*frame-ancestors([^;]*)/i.exec(headers.get("content-security-policy") ?? "")?.[1];
	if (ancestors === undefined) return true;
	const sources = ancestors.trim().split(/\s+/);
	return (
		sources.includes("*") || sources.some((source) => /^https?:$|^http:\/\/(127\.0\.0\.1|localhost)/i.test(source))
	);
}

/** Whether boxd's browser check ("This machine is asleep. Confirm you're human") answered instead of the app. */
export function challenged(response: Pick<Response, "headers">): boolean {
	return /challenge/i.test(response.headers.get("x-boxd-proxy") ?? "");
}

/** What listens on `port` on machine `id` (`ss`, listening TCP sockets): `no`, `loopback` alone, `yes`. */
export async function listeningOf(api: BoxdApi, id: string, port: number): Promise<PreviewCheck["listening"]> {
	const ran = await api.exec(id, `ss -ltnH 'sport = :${port}' 2>/dev/null || echo NO-SS`, 30_000);
	if (ran.stdout.includes("NO-SS")) return "unknown";
	return listeningIn(ran.stdout);
}

/** Ports the panel never offers: well-known system services (SSH, DNS, mail, RPC, printing). */
// 14500: boxd's own service on every machine, never an app.
const SYSTEM_PORTS: ReadonlySet<number> = new Set([22, 25, 53, 111, 631, 14500]);

/** The ports something listens on, on machine `id` (TCP), each once, in order; system and ephemeral ports left out. */
export async function listeningPorts(api: BoxdApi, id: string): Promise<{ port: number; loopback: boolean }[]> {
	const ran = await api.exec(id, "ss -ltnH 2>/dev/null", 30_000);
	return portsIn(ran.stdout);
}

/** `ss -ltnH` lines as `listeningPorts` reads them: a port open on any address that isn't loopback is reachable. */
export function portsIn(lines: string): { port: number; loopback: boolean }[] {
	const found = new Map<number, boolean>();
	for (const line of lines.split("\n")) {
		const local = line.trim().split(/\s+/)[3];
		const port = Number(/:(\d+)$/.exec(local ?? "")?.[1]);
		// Linux's ephemeral range (32768 and up) holds tools' own sockets, not apps a person previews.
		if (!Number.isInteger(port) || port < 1 || port >= 32768 || SYSTEM_PORTS.has(port)) continue;
		const loopback = listeningIn(line) === "loopback";
		found.set(port, (found.get(port) ?? true) && loopback);
	}
	return [...found].sort(([a], [b]) => a - b).map(([port, loopback]) => ({ port, loopback }));
}

/** `ss -ltnH` lines as `listeningOf` reads them. */
export function listeningIn(lines: string): PreviewCheck["listening"] {
	const local = lines
		.split("\n")
		.map((line) => line.trim().split(/\s+/)[3])
		.filter((address): address is string => address !== undefined && address !== "");
	if (local.length === 0) return "no";
	const loopback = (address: string) => /^(127\.[0-9.]+|\[::1\]|::1|localhost)(%[^:]*)?:\d+$/.test(address);
	return local.every(loopback) ? "loopback" : "yes";
}
