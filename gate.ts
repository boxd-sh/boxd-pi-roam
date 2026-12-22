// The preview's gate: a small program Pi puts on a boxd machine while its preview is private (see `preview.ts`). The
// machine's main address points at it; it lets a request through to the app on the machine's loopback only with the
// preview's key, HTTP and WebSocket. One file for Node.js, no dependencies, run by systemd (it starts again after a
// reboot), checked by its SHA-256 before every start as pi-env is. The key never reaches the machine: Pi writes only its
// SHA-256 there, in a file only the machine's user reads, never in a command's arguments.

import { createHash, randomBytes } from "node:crypto";
import type { BoxdApi } from "./boxd-api.ts";
import { daemonFile, TOOLS_DIR } from "./daemon.ts";

/** The port the gate listens on, on every address of the machine. */
export const GATE_PORT = 47830;

/** The gate's systemd unit: one per machine. */
export const GATE_UNIT = "boxd-pi-gate.service";

/** The folder of the gate's settings (mode 0700), below the account's home. */
export const GATE_DIR = ".local/share/pi/boxd-gate";

/** The gate's cookie. */
export const GATE_COOKIE = "__Host-boxd-pi";

/** The gate's program (Node.js, CommonJS). Kept free of backticks and template slots: it is one raw string. */
export const GATE_SOURCE = String.raw`// Pi Roam's preview gate on a boxd machine (boxd-pi-roam). The machine's main address points here while a preview is
// private. A request passes only with the preview's key (a cookie this gate set), and goes on to the app on this
// machine's loopback, HTTP and WebSocket. Its settings are in the file BOXD_PI_GATE_CONFIG names (mode 0600): the app's
// port, the address and the machine's host name it serves, and the SHA-256 of the key, never the key. It logs no
// request.
"use strict";
const { createHash, timingSafeEqual } = require("node:crypto");
const { readFileSync, statSync } = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const { hostname } = require("node:os");

const CONFIG = process.env.BOXD_PI_GATE_CONFIG || "";
const LISTEN = Number(process.env.BOXD_PI_GATE_PORT || "0");
// How long the app may take to answer a request's headers. Once it answered, a stream may stay quiet as long as it likes.
const ANSWER_MS = Number(process.env.BOXD_PI_GATE_ANSWER_MS || "120000");
const COOKIE = "__Host-boxd-pi";
const OWN = "/__boxd-pi/";
const OPEN = "/__boxd-pi/open";
const CHECK = "/__boxd-pi/check";
const HOP = new Set([
	"connection",
	"keep-alive",
	"proxy-connection",
	"proxy-authorization",
	"te",
	"trailer",
	"transfer-encoding",
	"upgrade",
]);

let config = null;
let stamp = "";

/** The settings now: read again when the file changed; null without a valid one. */
function current() {
	let now = "";
	try {
		const s = statSync(CONFIG);
		now = s.ino + ":" + s.size + ":" + s.mtimeMs;
	} catch {
		config = null;
		stamp = "";
		return null;
	}
	if (now !== stamp) {
		stamp = now;
		try {
			const c = JSON.parse(readFileSync(CONFIG, "utf8"));
			const ok =
				Number.isInteger(c.port) &&
				c.port > 0 &&
				c.port < 65536 &&
				c.port !== LISTEN &&
				typeof c.domain === "string" &&
				typeof c.host === "string" &&
				/^[0-9a-f]{64}$/.test(c.hash);
			config = ok ? { port: c.port, domain: c.domain.toLowerCase(), host: c.host, hash: Buffer.from(c.hash, "hex") } : null;
		} catch {
			config = null;
		}
	}
	return config;
}

/** Whether key is the preview's key: its SHA-256 compared in constant time. */
function isKey(c, key) {
	if (typeof key !== "string" || key.length < 32 || key.length > 128) return false;
	return timingSafeEqual(createHash("sha256").update(key).digest(), c.hash);
}

/** Whether this request reached the machine the settings were written for, at its own address. */
function ours(c, req) {
	const host = String(req.headers.host || "").toLowerCase().replace(/:\d+$/, "");
	return host === c.domain && hostname() === c.host;
}

/** The request's cookies without the gate's own, and whether one of the gate's was the key. */
function cookies(c, header) {
	let allowed = false;
	const kept = [];
	for (const part of String(header || "").split(";")) {
		const at = part.indexOf("=");
		const name = (at < 0 ? part : part.slice(0, at)).trim();
		if (name === COOKIE) {
			if (isKey(c, part.slice(at + 1).trim())) allowed = true;
		} else if (part.trim() !== "") kept.push(part.trim());
	}
	return { allowed, rest: kept.join("; ") };
}

/** The request's headers for the app: Host as the app knows itself, the gate's cookie gone, hop headers dropped. */
function forwarded(c, req, rest, upgrade) {
	const out = [];
	const raw = req.rawHeaders;
	for (let i = 0; i < raw.length; i += 2) {
		const name = raw[i].toLowerCase();
		if (name === "host" || name === "cookie" || name === "x-forwarded-host" || name === "x-forwarded-proto") continue;
		if (HOP.has(name) && !(upgrade && (name === "connection" || name === "upgrade"))) continue;
		out.push(raw[i], raw[i + 1]);
	}
	out.push("Host", "localhost:" + c.port);
	out.push("X-Forwarded-Host", String(req.headers.host || ""));
	out.push("X-Forwarded-Proto", String(req.headers["x-forwarded-proto"] || "https"));
	if (rest !== "") out.push("Cookie", rest);
	return out;
}

const PAGE_HEADERS = {
	"content-type": "text/html; charset=utf-8",
	"cache-control": "no-store",
	"referrer-policy": "no-referrer",
	"x-content-type-options": "nosniff",
};

/** A short page of the gate's own. */
function page(res, status, title, text, extra) {
	const body =
		'<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
		"<title>" + title + "</title>" +
		'<body style="font:15px system-ui,sans-serif;margin:3em auto;max-width:32em;padding:0 1em;color:#333">' +
		'<p id="m">' + text + "</p>" + (extra || "");
	res.writeHead(status, Object.assign({ "content-length": Buffer.byteLength(body) }, PAGE_HEADERS));
	res.end(body);
}

/** The page a private link opens: the key, after "#", never reaches a server; it is posted once for the cookie. */
const OPENER =
	"<script>(async () => {" +
	"const m = document.getElementById('m');" +
	"const key = location.hash.slice(1);" +
	"const to = new URLSearchParams(location.search).get('to') || '/';" +
	"history.replaceState(null, '', location.pathname);" +
	"if (key === '') { m.textContent = 'This link has no key. Copy the private link again from Pi.'; return; }" +
	"const r = await fetch(location.pathname, { method: 'POST', body: key, credentials: 'same-origin', cache: 'no-store' });" +
	"if (r.status !== 204) { m.textContent = 'This link no longer opens the preview. Copy the private link again from Pi.'; return; }" +
	"const c = await fetch('" + CHECK + "', { credentials: 'same-origin', cache: 'no-store' });" +
	"if (c.status === 204) { location.replace(/^\\/(?![\\/\\\\])/.test(to) ? to : '/'); return; }" +
	"try { parent.postMessage({ boxdPi: 'blocked' }, '*'); } catch {}" +
	"m.textContent = 'This browser keeps the preview\\u2019s cookie out of this frame. ';" +
	"const a = document.createElement('a'); a.textContent = 'Open it in a new tab'; a.target = '_blank'; a.rel = 'noreferrer';" +
	"a.href = location.pathname + '?to=' + encodeURIComponent(to) + '#' + key; m.append(a);" +
	"})();</script>";

/** The gate's own paths: the opener (GET), the key for a cookie (POST), the check (GET). */
function own(c, req, res) {
	const path = req.url.split("?")[0];
	if (path === OPEN && req.method === "GET") return page(res, 200, "Opening the preview", "Opening the preview…", OPENER);
	if (path === CHECK && req.method === "GET") {
		res.writeHead(cookies(c, req.headers.cookie).allowed ? 204 : 401, { "cache-control": "no-store" });
		return res.end();
	}
	if (path === OPEN && req.method === "POST") {
		let body = "";
		let big = false;
		req.setEncoding("utf8");
		req.on("data", (chunk) => {
			body += chunk;
			if (body.length > 256) {
				big = true;
				req.destroy();
			}
		});
		req.on("end", () => {
			if (big) return;
			const key = body.trim();
			if (!isKey(c, key)) {
				res.writeHead(403, { "cache-control": "no-store" });
				return res.end();
			}
			res.writeHead(204, {
				"cache-control": "no-store",
				"set-cookie": COOKIE + "=" + key + "; Path=/; Secure; HttpOnly; SameSite=None; Partitioned",
			});
			res.end();
		});
		return;
	}
	if (path === OPEN || path === CHECK) {
		res.writeHead(405, { allow: path === OPEN ? "GET, POST" : "GET", "content-length": 0 });
		return res.end();
	}
	res.writeHead(404, { "content-length": 0 });
	res.end();
}

const PRIVATE_TEXT = "This preview is private. Open it from the Preview panel in Pi, or with its private link.";

const server = http.createServer(
	{ maxHeaderSize: 16384, headersTimeout: 20000, requestTimeout: 300000, keepAliveTimeout: 5000 },
	(req, res) => {
		const c = current();
		if (c === null) return page(res, 503, "No preview", "No preview is open on this machine.");
		if (!ours(c, req)) return page(res, 421, "Not this machine", "This address doesn’t open this preview.");
		if (req.url.startsWith(OWN)) return own(c, req, res);
		const { allowed, rest } = cookies(c, req.headers.cookie);
		if (!allowed) return page(res, 401, "Private preview", PRIVATE_TEXT);
		const up = http.request({
			host: "localhost",
			port: c.port,
			method: req.method,
			path: req.url,
			headers: forwarded(c, req, rest, false),
			setHost: false,
			timeout: ANSWER_MS,
		});
		up.on("response", (answer) => {
			// An event stream or a long poll is quiet for minutes: no limit once the app answered.
			up.setTimeout(0);
			const headers = [];
			for (let i = 0; i < answer.rawHeaders.length; i += 2)
				if (!HOP.has(answer.rawHeaders[i].toLowerCase())) headers.push(answer.rawHeaders[i], answer.rawHeaders[i + 1]);
			res.writeHead(answer.statusCode || 502, answer.statusMessage, headers);
			answer.pipe(res);
		});
		up.on("timeout", () => up.destroy(new Error("timeout")));
		up.on("error", () => {
			if (!res.headersSent) page(res, 502, "Nothing answers", "Nothing answers on port " + c.port + " on the machine.");
			else res.destroy();
		});
		res.on("close", () => up.destroy());
		req.pipe(up);
	},
);

server.on("upgrade", (req, socket, head) => {
	const refuse = (status) => {
		socket.end("HTTP/1.1 " + status + "\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
	};
	const c = current();
	if (c === null) return refuse("503 Service Unavailable");
	if (!ours(c, req)) return refuse("421 Misdirected Request");
	if (req.url.startsWith(OWN)) return refuse("404 Not Found");
	const { allowed, rest } = cookies(c, req.headers.cookie);
	if (!allowed) return refuse("401 Unauthorized");
	const up = net.connect({ host: "localhost", port: c.port });
	up.setTimeout(10000, () => up.destroy());
	up.on("connect", () => {
		up.setTimeout(0);
		const headers = forwarded(c, req, rest, true);
		let text = req.method + " " + req.url + " HTTP/1.1\r\n";
		for (let i = 0; i < headers.length; i += 2) text += headers[i] + ": " + headers[i + 1] + "\r\n";
		up.write(text + "\r\n");
		if (head.length > 0) up.write(head);
		socket.pipe(up).pipe(socket);
	});
	up.on("error", () => socket.destroy());
	up.on("close", () => socket.destroy());
	socket.on("error", () => up.destroy());
	socket.on("close", () => up.destroy());
});

server.on("clientError", (error, socket) => {
	const status = error && error.code === "HPE_HEADER_OVERFLOW" ? "431 Request Header Fields Too Large" : "400 Bad Request";
	if (socket.writable) socket.end("HTTP/1.1 " + status + "\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
});

server.listen(LISTEN, "0.0.0.0");
`;

/** The gate's file and its SHA-256. */
export const GATE_FILE = daemonFile(new TextEncoder().encode(GATE_SOURCE));

/** How long checking and putting the gate in place may take. */
const GATE_MS = 90_000;

/** The exit code of the gate's start when its file is missing or changed: systemd doesn't start it again then. */
const CHANGED_EXIT = 97;

/** A new key for a private preview: 256 random bits. */
export function newKey(): string {
	return randomBytes(32).toString("base64url");
}

/** What the gate keeps of a key: its SHA-256. */
export function keyHash(key: string): string {
	return createHash("sha256").update(key).digest("hex");
}

/**
 * A private preview's link: the gate's opener, with the key after `#` (a browser never sends it to a server, nor in a
 * Referer), and the path to show after it.
 */
export function privateLink(domain: string, key: string, path = "/"): string {
	const to = path === "/" || path === "" ? "" : `?to=${encodeURIComponent(path)}`;
	return `https://${domain}/__boxd-pi/open${to}#${key}`;
}

/** What the gate is set to: the app's port, the address it answers at, the SHA-256 of the key. */
export type GateSettings = { readonly port: number; readonly domain: string; readonly hash: string };

/** The gate's file name: named by its content. */
function gateName(): string {
	return `boxd-pi-gate-${GATE_FILE.sha256.slice(0, 32)}.cjs`;
}

/** What the probe found on the machine. */
type Found = {
	readonly node: string;
	readonly host: string;
	readonly home: string;
	readonly user: string;
	readonly gate: string;
	readonly config: string;
	readonly unit: string;
	readonly active: string;
	/** Whether something listens on the gate's port: systemd says active before Node listens. */
	readonly listening: boolean;
};

/** The settings file's text for `settings` on host `host`. */
export function configText(settings: GateSettings, host: string): string {
	return `${JSON.stringify({ port: settings.port, domain: settings.domain, host, hash: settings.hash })}\n`;
}

/** The gate's systemd unit for the machine `found` describes. */
export function unitText(found: Pick<Found, "node" | "home" | "user">): string {
	const file = `${found.home}/${TOOLS_DIR}/${gateName()}`;
	return [
		"[Unit]",
		"Description=Pi Roam preview gate (boxd-pi-roam)",
		"After=network.target",
		"[Service]",
		`User=${found.user}`,
		`Environment=BOXD_PI_GATE_CONFIG=${found.home}/${GATE_DIR}/config.json`,
		`Environment=BOXD_PI_GATE_PORT=${GATE_PORT}`,
		`ExecStart=/bin/sh -c 'echo "${GATE_FILE.sha256}  ${file}" | sha256sum -c --status || exit ${CHANGED_EXIT}; exec ${found.node} ${file}'`,
		"Restart=always",
		"RestartSec=2",
		`RestartPreventExitStatus=${CHANGED_EXIT}`,
		"[Install]",
		"WantedBy=multi-user.target",
		"",
	].join("\n");
}

/** The SHA-256 of `text`, in hex. */
function sha(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

/** Reads what the machine has of the gate now (and makes its settings folder). */
async function probe(api: BoxdApi, id: string): Promise<Found> {
	const script = [
		`d="$HOME/${GATE_DIR}"; mkdir -p "$d" && chmod 700 "$d"`,
		`h() { sha256sum "$1" 2>/dev/null | cut -d' ' -f1; }`,
		`echo "node=$(command -v node)"`,
		`echo "host=$(hostname)"`,
		`echo "home=$HOME"`,
		`echo "user=$(id -un)"`,
		`echo "gate=$(h "$HOME/${TOOLS_DIR}/${gateName()}")"`,
		`echo "config=$(h "$d/config.json")"`,
		`echo "unit=$(h /etc/systemd/system/${GATE_UNIT})"`,
		`echo "active=$(systemctl is-active ${GATE_UNIT} 2>/dev/null)"`,
		`echo "listening=$(ss -ltnH 'sport = :${GATE_PORT}' 2>/dev/null | grep -c .)"`,
	].join("\n");
	const ran = await api.exec(id, script, GATE_MS);
	if (ran.exitCode !== 0) throw new Error(`boxd: reading the preview's gate failed: ${ran.stderr.trim()}`);
	const value = (name: string) => new RegExp(`^${name}=(.*)$`, "m").exec(ran.stdout)?.[1]?.trim() ?? "";
	return {
		node: value("node"),
		host: value("host"),
		home: value("home"),
		user: value("user"),
		gate: value("gate"),
		config: value("config"),
		unit: value("unit"),
		active: value("active"),
		listening: Number(value("listening")) > 0,
	};
}

/**
 * Puts the gate on machine `id` set to `settings`, running: only what differs is written (its file, checked by its
 * SHA-256 after the upload; its settings; its unit), and it is started when it isn't running or its file or unit
 * changed. It waits until the gate listens (just after a boot systemd says it runs before it does). The gate reads
 * changed settings itself. Safe to repeat; with all in place it is one command.
 */
export async function ensureGate(api: BoxdApi, id: string, settings: GateSettings): Promise<void> {
	const found = await probe(api, id);
	if (!found.node.startsWith("/"))
		throw new Error("boxd: a private preview needs Node.js on the machine, and `node` isn't there");
	if (found.home === "" || found.user === "" || found.host === "")
		throw new Error("boxd: the machine didn't say its home, user and host name");
	const config = configText(settings, found.host);
	const unit = unitText(found);
	const newGate = found.gate !== GATE_FILE.sha256;
	const newConfig = found.config !== sha(config);
	const newUnit = found.unit !== sha(unit);
	if (!newGate && !newConfig && !newUnit && found.active === "active" && found.listening) return;
	const tag = randomBytes(6).toString("hex");
	const gateTemp = `${TOOLS_DIR}/.${gateName()}.${tag}.tmp`;
	const configTemp = `${GATE_DIR}/.config.${tag}.tmp`;
	const unitTemp = `${GATE_DIR}/.unit.${tag}.tmp`;
	if (newGate) await api.write(id, gateTemp, GATE_FILE.bytes, 0o644);
	if (newConfig) await api.write(id, configTemp, new TextEncoder().encode(config), 0o600);
	if (newUnit) await api.write(id, unitTemp, new TextEncoder().encode(unit), 0o600);
	const tools = `"$HOME/${TOOLS_DIR}"`;
	const script = [
		"set -e",
		newGate
			? `if [ "$(sha256sum "$HOME/${gateTemp}" | cut -d' ' -f1)" != ${GATE_FILE.sha256} ]; then rm -f "$HOME/${gateTemp}"; echo "the upload of the gate is corrupt" >&2; exit 1; fi`
			: ":",
		newGate ? `mv -f "$HOME/${gateTemp}" ${tools}/${gateName()}` : ":",
		newGate
			? `for old in ${tools}/boxd-pi-gate-*.cjs; do [ "$old" = ${tools}/${gateName()} ] || rm -f "$old"; done`
			: ":",
		newConfig ? `chmod 600 "$HOME/${configTemp}"; mv -f "$HOME/${configTemp}" "$HOME/${GATE_DIR}/config.json"` : ":",
		newUnit
			? `sudo -n install -m 644 "$HOME/${unitTemp}" /etc/systemd/system/${GATE_UNIT}; rm -f "$HOME/${unitTemp}"; sudo -n systemctl daemon-reload`
			: ":",
		`sudo -n systemctl enable ${GATE_UNIT} >/dev/null 2>&1`,
		newGate || newUnit || found.active !== "active" ? `sudo -n systemctl restart ${GATE_UNIT}` : ":",
		`i=0; while [ $i -lt 30 ]; do ss -ltnH 'sport = :${GATE_PORT}' | grep -q . && exit 0; sleep 0.5; i=$((i+1)); done`,
		`echo "the gate didn't start: $(systemctl is-active ${GATE_UNIT})" >&2; exit 1`,
	].join("\n");
	const ran = await api.exec(id, script, GATE_MS);
	if (ran.exitCode !== 0) throw new Error(`boxd: starting the preview's gate failed: ${ran.stderr.trim()}`);
}

/** Stops the gate on machine `id` and removes it, its unit and its settings. Safe to repeat. Whether it had the unit. */
export async function stopGate(api: BoxdApi, id: string): Promise<boolean> {
	const script = [
		`if [ -f /etc/systemd/system/${GATE_UNIT} ]; then`,
		`  echo ${GATE_WAS}`,
		`  sudo -n systemctl disable --now ${GATE_UNIT} >/dev/null 2>&1 || true`,
		`  sudo -n rm -f /etc/systemd/system/${GATE_UNIT}; sudo -n systemctl daemon-reload || true`,
		"fi",
		`rm -rf "$HOME/${GATE_DIR}"; rm -f "$HOME/${TOOLS_DIR}"/boxd-pi-gate-*.cjs`,
	].join("\n");
	const ran = await api.exec(id, script, GATE_MS);
	if (ran.exitCode !== 0) throw new Error(`boxd: stopping the preview's gate failed: ${ran.stderr.trim()}`);
	return ran.stdout.includes(GATE_WAS);
}

/** What `stopGate`'s script prints when the machine had the gate's unit. */
const GATE_WAS = "boxd-pi-gate-was-there";
