// The preview's gate (`gate.ts`), run as it runs on a machine (its one file, by Node, with its settings file) in front
// of a stand-in app on this computer's loopback: it lets a request through only with the key, trades the key for its
// cookie on its own path, strips its cookie, sets Host as the app knows itself, streams, passes WebSocket upgrades,
// refuses other methods of its own path, limits header size, refuses another address or another machine (a fork), and
// reads new settings (New link) at once. Also the commands Pi runs on the machine.

import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { configText, GATE_COOKIE, GATE_FILE, GATE_SOURCE, keyHash, newKey, privateLink, unitText } from "../gate.ts";

const DOMAIN = "box-1.nyc.boxd.sh";
let dir: string;
let config: string;
let gate: ChildProcess;
let gatePort: number;
let app: http.Server;
let appPort: number;
let key: string;
/** What the app saw of the last request. */
let seen: { host?: string; cookie?: string; forwardedHost?: string; proto?: string; url?: string } = {};

/** Writes the gate's settings: the app's port, this computer as the machine, the key's SHA-256. */
async function settings(text: string): Promise<void> {
	await writeFile(`${config}.tmp`, text, { mode: 0o600 });
	const { rename } = await import("node:fs/promises");
	await rename(`${config}.tmp`, config);
}

/** A free port on this computer. */
async function freePort(): Promise<number> {
	const server = net.createServer().listen(0, "127.0.0.1");
	await new Promise((r) => server.once("listening", r));
	const port = (server.address() as AddressInfo).port;
	await new Promise((r) => server.close(r));
	return port;
}

/** A request to the gate as boxd's proxy sends it: Host is the machine's address. */
function ask(
	path: string,
	init: { method?: string; headers?: Record<string, string>; body?: string; host?: string } = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
	return new Promise((resolve, reject) => {
		const request = http.request(
			{
				host: "127.0.0.1",
				port: gatePort,
				path,
				method: init.method ?? "GET",
				headers: { host: init.host ?? DOMAIN, ...init.headers },
			},
			(response) => {
				let body = "";
				response.setEncoding("utf8");
				response.on("data", (chunk) => {
					body += chunk;
				});
				response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body }));
			},
		);
		request.on("error", reject);
		request.end(init.body);
	});
}

const cookie = (value: string) => ({ cookie: `theme=dark; ${GATE_COOKIE}=${value}; cart=3` });

before(async () => {
	dir = await mkdtemp(join(tmpdir(), "boxd-pi-gate-"));
	config = join(dir, "config.json");
	app = http.createServer((request, response) => {
		seen = {
			host: request.headers.host,
			cookie: request.headers.cookie,
			forwardedHost: request.headers["x-forwarded-host"] as string,
			proto: request.headers["x-forwarded-proto"] as string,
			url: request.url,
		};
		if (request.url === "/quiet") {
			// An event stream quiet for longer than the gate waits for an answer's headers.
			response.writeHead(200, { "content-type": "text/event-stream" });
			response.write("data: first\n\n");
			setTimeout(() => response.end("data: later\n\n"), 900);
			return;
		}
		if (request.url === "/stream") {
			response.writeHead(200, { "content-type": "text/event-stream" });
			response.write("data: first\n\n");
			setTimeout(() => response.end("data: last\n\n"), 400);
			return;
		}
		response.writeHead(200, { "content-type": "text/plain", "set-cookie": "app=1; Path=/" });
		response.end(`app ${request.method} ${request.url}`);
	});
	// A WebSocket-like upgrade: the app answers 101 and echoes what comes after.
	app.on("upgrade", (request, socket) => {
		seen = { host: request.headers.host, cookie: request.headers.cookie, url: request.url };
		socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
		socket.on("data", (data) => socket.write(data));
	});
	// On loopback alone, as a dev server started without --host.
	app.listen(0, "127.0.0.1");
	await new Promise((r) => app.once("listening", r));
	appPort = (app.address() as AddressInfo).port;
	key = newKey();
	await settings(configText({ port: appPort, domain: DOMAIN, hash: keyHash(key) }, hostname()));
	const file = join(dir, "gate.cjs");
	await writeFile(file, GATE_SOURCE);
	gatePort = await freePort();
	gate = spawn(process.execPath, [file], {
		// The app's answer is awaited 300 ms here (2 minutes on a machine), so a quiet stream outlasts it in the test.
		env: { BOXD_PI_GATE_CONFIG: config, BOXD_PI_GATE_PORT: String(gatePort), BOXD_PI_GATE_ANSWER_MS: "300" },
		stdio: ["ignore", "inherit", "inherit"],
	});
	for (let i = 0; i < 100; i++) {
		const up = await ask("/").then(
			() => true,
			() => false,
		);
		if (up) break;
		await new Promise((r) => setTimeout(r, 50));
	}
});

after(async () => {
	gate?.kill();
	app?.close();
	await rm(dir, { recursive: true, force: true });
});

describe("the preview's gate", () => {
	it("refuses a request without the key, or with another key", async () => {
		const none = await ask("/");
		assert.equal(none.status, 401);
		assert.match(none.body, /This preview is private/);
		assert.equal((await ask("/", { headers: cookie(newKey()) })).status, 401);
		assert.equal((await ask("/", { headers: cookie("short") })).status, 401);
		assert.equal(seen.url, undefined, "the app saw nothing");
	});

	it("lets the key through, with Host as the app knows itself, its own cookie gone and the others kept", async () => {
		const passed = await ask("/shop?x=1", { headers: { ...cookie(key), "x-forwarded-proto": "https" } });
		assert.equal(passed.status, 200);
		assert.equal(passed.body, "app GET /shop?x=1");
		assert.equal(passed.headers["set-cookie"]?.[0], "app=1; Path=/", "the app's own cookies pass");
		assert.equal(seen.host, `localhost:${appPort}`);
		assert.equal(seen.forwardedHost, DOMAIN);
		assert.equal(seen.proto, "https");
		assert.equal(seen.cookie, "theme=dark; cart=3");
		assert.ok(!JSON.stringify(seen).includes(key), "the app never sees the key");
		const posted = await ask("/api", { method: "POST", headers: cookie(key), body: "hello" });
		assert.equal(posted.body, "app POST /api");
	});

	it("trades the key from a private link for its cookie, on its own path only", async () => {
		const opener = await ask("/__boxd-pi/open");
		assert.equal(opener.status, 200);
		assert.equal(opener.headers["referrer-policy"], "no-referrer");
		assert.equal(opener.headers["cache-control"], "no-store");
		assert.match(opener.body, /location\.hash/);
		const traded = await ask("/__boxd-pi/open", { method: "POST", body: key });
		assert.equal(traded.status, 204);
		const set = traded.headers["set-cookie"]?.[0] ?? "";
		assert.equal(set, `${GATE_COOKIE}=${key}; Path=/; Secure; HttpOnly; SameSite=None; Partitioned`);
		assert.equal((await ask("/__boxd-pi/open", { method: "POST", body: newKey() })).status, 403);
		const big = await ask("/__boxd-pi/open", { method: "POST", body: "x".repeat(4096) }).then(
			(answer) => answer.status,
			() => "closed",
		);
		assert.notEqual(big, 204, "a body over 256 bytes is no key");
		for (const method of ["PUT", "DELETE", "PATCH"])
			assert.equal((await ask("/__boxd-pi/open", { method })).status, 405, method);
		assert.equal((await ask("/__boxd-pi/check", { headers: cookie(key) })).status, 204);
		assert.equal((await ask("/__boxd-pi/check")).status, 401);
		assert.equal((await ask("/__boxd-pi/check", { method: "POST" })).status, 405);
		assert.equal((await ask("/__boxd-pi/other", { headers: cookie(key) })).status, 404);
		assert.equal(seen.url?.startsWith("/__boxd-pi"), false, "its own paths never reach the app");
	});

	it("streams the app's answer as it comes", async () => {
		const first = await new Promise<number>((resolve, reject) => {
			const started = Date.now();
			http
				.get(
					{ host: "127.0.0.1", port: gatePort, path: "/stream", headers: { host: DOMAIN, ...cookie(key) } },
					(r) => {
						r.once("data", () => resolve(Date.now() - started));
					},
				)
				.on("error", reject);
		});
		assert.ok(first < 350, `the first event came after ${first} ms, before the app ended`);
	});

	it("keeps an event stream open while it is quiet longer than the wait for an answer", async () => {
		const body = await new Promise<string>((resolve, reject) => {
			let text = "";
			http
				.get(
					{ host: "127.0.0.1", port: gatePort, path: "/quiet", headers: { host: DOMAIN, ...cookie(key) } },
					(r) => {
						r.on("data", (chunk: Buffer) => {
							text += chunk.toString();
						});
						r.on("end", () => resolve(text));
						r.on("error", () => resolve(text));
						r.on("aborted", () => resolve(text));
					},
				)
				.on("error", reject);
		});
		assert.match(body, /data: later/, `the stream was cut: ${JSON.stringify(body)}`);
	});

	it("passes a WebSocket upgrade with the key, and refuses one without", async () => {
		const upgrade = (headers: string) =>
			new Promise<string>((resolve) => {
				const socket = net.connect(gatePort, "127.0.0.1", () => {
					socket.write(
						`GET /hmr HTTP/1.1\r\nHost: ${DOMAIN}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n${headers}\r\n`,
					);
				});
				let text = "";
				socket.on("data", (data) => {
					text += data.toString();
					if (text.includes("\r\n\r\n") && !text.includes("ping")) socket.write("ping");
					if (text.includes("ping") || text.startsWith("HTTP/1.1 4")) {
						socket.destroy();
						resolve(text);
					}
				});
				socket.on("close", () => resolve(text));
			});
		const passed = await upgrade(`Cookie: ${GATE_COOKIE}=${key}; theme=dark\r\n`);
		assert.match(passed, /^HTTP\/1\.1 101/);
		assert.match(passed, /ping$/);
		assert.equal(seen.host, `localhost:${appPort}`);
		assert.equal(seen.cookie, "theme=dark");
		assert.match(await upgrade(""), /^HTTP\/1\.1 401/);
	});

	it("refuses headers over 16 KiB", async () => {
		const big = await ask("/", { headers: { ...cookie(key), "x-big": "a".repeat(20_000) } });
		assert.equal(big.status, 431);
	});

	it("answers only at its own address and on its own machine: a fork's copy refuses the old key", async () => {
		assert.equal((await ask("/", { headers: cookie(key), host: "box-2.nyc.boxd.sh" })).status, 421);
		await settings(configText({ port: appPort, domain: DOMAIN, hash: keyHash(key) }, "another-machine"));
		assert.equal((await ask("/", { headers: cookie(key) })).status, 421);
		await settings(configText({ port: appPort, domain: DOMAIN, hash: keyHash(key) }, hostname()));
		assert.equal((await ask("/", { headers: cookie(key) })).status, 200);
	});

	it("reads new settings at once: after New link the old key opens nothing", async () => {
		const next = newKey();
		await settings(configText({ port: appPort, domain: DOMAIN, hash: keyHash(next) }, hostname()));
		assert.equal((await ask("/", { headers: cookie(key) })).status, 401);
		assert.equal((await ask("/", { headers: cookie(next) })).status, 200);
		key = next;
	});

	it("says no preview is open without settings, and when nothing answers", async () => {
		const { rm: remove } = await import("node:fs/promises");
		await remove(config);
		assert.equal((await ask("/", { headers: cookie(key) })).status, 503);
		await settings(configText({ port: await freePort(), domain: DOMAIN, hash: keyHash(key) }, hostname()));
		const nothing = await ask("/", { headers: cookie(key) });
		assert.equal(nothing.status, 502);
		await settings(configText({ port: appPort, domain: DOMAIN, hash: keyHash(key) }, hostname()));
	});
});

describe("the gate on a machine", () => {
	it("is one file, its SHA-256 checked before every start, and its unit restarts it", () => {
		assert.equal(GATE_FILE.sha256, createHash("sha256").update(GATE_SOURCE).digest("hex"));
		assert.doesNotMatch(GATE_SOURCE, /require\("(?!node:)/, "no dependencies");
		const unit = unitText({ node: "/usr/local/bin/node", home: "/home/boxd", user: "boxd" });
		assert.match(unit, new RegExp(`echo "${GATE_FILE.sha256}  /home/boxd/\\S+\\.cjs" \\| sha256sum -c --status`));
		assert.match(unit, /^Restart=always$/m);
		assert.match(unit, /^WantedBy=multi-user\.target$/m);
		assert.match(unit, /^User=boxd$/m);
	});

	it("keeps the key off the machine: its settings hold the SHA-256 alone", () => {
		const secret = newKey();
		assert.match(secret, /^[A-Za-z0-9_-]{43}$/, "256 bits");
		const text = configText({ port: 5173, domain: DOMAIN, hash: keyHash(secret) }, "box-1");
		assert.ok(!text.includes(secret));
		assert.equal(JSON.parse(text).hash, createHash("sha256").update(secret).digest("hex"));
	});

	it("makes links that keep the key after #, out of servers and Referers", () => {
		assert.equal(privateLink(DOMAIN, "k"), `https://${DOMAIN}/__boxd-pi/open#k`);
		assert.equal(privateLink(DOMAIN, "k", "/a b?c"), `https://${DOMAIN}/__boxd-pi/open?to=%2Fa%20b%3Fc#k`);
	});
});
