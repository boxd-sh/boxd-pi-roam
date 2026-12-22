// A machine's live preview: an app listening on a port of the machine, reached at the machine's main address
// (`https://<machine>.<zone>`). Opening one points the machine's default route at the port; closing it puts the route
// back as it was before the first preview (a port, or `auto`: the one boxd finds). One port at a time per machine, as
// a machine has one main address. Pi never creates a named address (it would get a certificate of its own carrying the
// machine's name) and never changes whether boxd asks visitors to sign in.
//
// The address is an open link while boxd asks no sign-in: anyone with it opens the app. So a person or an agent opens a
// preview only by saying so (`public`), and a machine Pi didn't make (attached) only by a person who confirmed it (the
// Preview panel asks first). An app that listens on 127.0.0.1 alone can't be reached from the address: opening is
// refused with what to do.

import { invalid, type MessageData } from "@earendil-works/pi-roam/v1";
import type { BoxdApi } from "./boxd-api.ts";
import type { PreviewBy, PreviewCheck, PreviewView } from "./contract.ts";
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
};

/** Opening a preview of `port`. */
export type PreviewOpen = {
	readonly port: number;
	/**
	 * Whether the opener said the link may be open (Anyone with the link; an agent's `public`); none: not said;
	 * `as-is`: a person who read what the address is in the Preview panel (an open link, or one behind boxd's sign-in).
	 */
	readonly public: boolean | "as-is" | undefined;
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
 * for an open link unless the opener said so, on a port other than the one previewed unless a person confirmed the
 * switch, and on a port that listens on 127.0.0.1 alone. The machine is woken first. Opening the port previewed now
 * points the address at it again and changes nothing else. The route before the first preview is stored before the
 * route changes, so a close always finds it.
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
	if (request.public === "as-is") {
		// The panel said which it is before the person opened it.
	} else if (route.signIn && request.public === true)
		throw refuse(
			"previewSignIn",
			"the machine's address asks for a boxd sign-in, which Pi never changes: open the preview without public",
		);
	else if (!route.signIn && request.public !== true)
		throw refuse(
			"previewOpenLink",
			"a preview is an open link (anyone with it can open the app): call open again with public: true, and tell the person",
		);
	const now = await parts.read();
	if (now !== null && now.port !== request.port && !request.replace)
		throw refuse(
			"previewOtherPort",
			`port ${now.port} is previewed, and a machine previews one port at a time: close that preview first`,
			String(now.port),
		);
	const listening = await listeningOf(api, id, request.port);
	if (listening === "loopback")
		throw refuse(
			"previewLoopback",
			`port ${request.port} listens on 127.0.0.1 only, which the machine's address can't reach: start the app on 0.0.0.0 (Vite: --host 0.0.0.0, and server.allowedHosts: [".boxd.sh"]), then open again`,
			String(request.port),
		);
	const preview: Preview = {
		port: request.port,
		before: now?.before ?? (route.auto ? "auto" : route.port),
		domain: route.domain,
		signIn: route.signIn,
		opened: now !== null && now.port === request.port ? now.opened : request.by,
		name: request.name ?? (now !== null && now.port === request.port ? now.name : ""),
		title: now !== null && now.port === request.port ? now.title : "",
		at: now !== null && now.port === request.port ? now.at : Date.now(),
	};
	await parts.write(preview);
	try {
		if (route.auto || route.port !== request.port) await api.setRoutePort(id, request.port);
	} catch (error) {
		// Only a definite refusal left the address as it was. A call cut off (no answer in time, boxd unreachable) may
		// still land at boxd: the preview stays recorded, so a close puts the address back.
		if (!mayHaveLanded(error)) await parts.write(now);
		throw error;
	}
	return preview;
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
export async function closePreview(parts: Pick<PreviewParts, "api" | "id" | "read" | "write">): Promise<void> {
	const now = await parts.read();
	if (now === null) return;
	try {
		await parts.api.setRoutePort(parts.id, now.before);
	} catch (error) {
		const code = (error as { code?: unknown } | null)?.code;
		if (code !== "notFound" && code !== "machineGone") throw error;
	}
	await parts.write(null);
}

/** `preview` as pages see it. */
export function previewView(preview: Preview): PreviewView {
	return {
		port: preview.port,
		url: urlOf(preview),
		signIn: preview.signIn,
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

/** What answers the address: `fetch` with a manual redirect and a time limit. */
export type Fetcher = (url: string, init: { redirect: "manual"; signal: AbortSignal }) => Promise<Response>;

/** How long a check waits for the address. */
const CHECK_MS = 15_000;

/**
 * Checks a preview (see `PreviewCheck`): what listens on its port on the machine, and what its address answers (the
 * machine is woken first, so boxd's bot check, which guards waking it, isn't what answers).
 */
export async function checkPreview(parts: PreviewParts, preview: Preview, fetcher: Fetcher): Promise<PreviewCheck> {
	await parts.wake();
	const listening = await listeningOf(parts.api, parts.id, preview.port).catch(() => "unknown" as const);
	try {
		const response = await fetcher(urlOf(preview), { redirect: "manual", signal: AbortSignal.timeout(CHECK_MS) });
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
const SYSTEM_PORTS: ReadonlySet<number> = new Set([22, 25, 53, 111, 631]);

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
