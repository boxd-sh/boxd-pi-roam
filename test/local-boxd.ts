// A boxd whose machines are folders on this computer: each machine's home is a temporary folder, its commands run in a
// shell there, and a stream starts the program with plain pipes in its own process group. With Pi Roam's own pi-env
// daemon for this computer, the plugin's whole path (daemon check and upload, stream, relay, connector) runs here
// without boxd.

import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { BoxdExecResult, BoxdStream } from "../boxd-api.ts";
import { FakeBoxd, Queue } from "./fake-boxd.ts";

/** The fake boxd with machines on this computer: see the file's head. */
export class LocalBoxd extends FakeBoxd {
	readonly #root: string;
	readonly children = new Set<ChildProcess>();

	constructor(root: string) {
		super();
		this.#root = root;
	}

	/** Machine `id`'s home folder. */
	home(id: string): string {
		const home = join(this.#root, id);
		mkdirSync(home, { recursive: true });
		return home;
	}

	#env(id: string): NodeJS.ProcessEnv {
		return { HOME: this.home(id), PATH: process.env.PATH ?? "/usr/bin:/bin" };
	}

	override async exec(id: string, command: string): Promise<BoxdExecResult> {
		await super.exec(id, command);
		const ran = spawnSync("sh", ["-c", command], { cwd: this.home(id), env: this.#env(id), encoding: "utf8" });
		return { exitCode: ran.status ?? -1, stdout: ran.stdout, stderr: ran.stderr };
	}

	override async write(id: string, path: string, bytes: Uint8Array, mode = 0o644): Promise<void> {
		await super.write(id, path, bytes);
		const file = join(this.home(id), path);
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, bytes, { mode });
	}

	override stream(id: string, argv: readonly string[]): BoxdStream {
		this.calls.push("stream");
		const child = spawn(argv[0]!, argv.slice(1), {
			cwd: this.home(id),
			env: this.#env(id),
			stdio: ["pipe", "pipe", "pipe"],
			detached: true,
		});
		this.children.add(child);
		const stdout = new Queue();
		const stderr = new Queue();
		child.stdout!.on("data", (chunk: Buffer) => stdout.push(new Uint8Array(chunk)));
		child.stderr!.on("data", (chunk: Buffer) => stderr.push(new Uint8Array(chunk)));
		const exit = new Promise<number>((resolve) =>
			child.on("close", (code) => {
				this.children.delete(child);
				stdout.close();
				stderr.close();
				resolve(code ?? -1);
			}),
		);
		child.stdin!.on("error", () => {});
		return {
			stdout,
			stderr,
			write: (data) => {
				if (child.stdin!.writable) child.stdin!.write(data);
			},
			end: () => child.stdin!.end(),
			close: () => {
				try {
					if (child.pid !== undefined) process.kill(-child.pid, "SIGTERM");
				} catch {
					// Gone already.
				}
			},
			wait: () => exit,
		};
	}

	/** Ends every program still running. */
	stopAll(): void {
		for (const child of this.children) {
			try {
				if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
			} catch {
				// Gone already.
			}
		}
	}
}
