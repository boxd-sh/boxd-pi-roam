// pi-env's daemon on a boxd machine: where it lives, the command that starts it (checking its SHA-256 first, every
// time), and putting it there when it is missing or changed. The daemon comes from Pi Roam's own pi-env package
// (`piEnvDaemons`), the same one its SSH hosts get.

import { createHash, randomBytes } from "node:crypto";
import type { BoxdApi } from "./boxd-api.ts";

/** A daemon binary for one system, and its SHA-256. */
export type DaemonFile = { readonly bytes: Uint8Array; readonly sha256: string };

/** The machine's architectures as `uname -m` names them, as pi-env's `bin/` names them. */
export const ARCHES: Readonly<Record<string, "x64" | "arm64">> = {
	x86_64: "x64",
	amd64: "x64",
	aarch64: "arm64",
	arm64: "arm64",
};

/** pi-env's Tools folder on Linux, below the account's home (pi-env's `docs/paths.md`). */
export const TOOLS_DIR = ".local/share/pi/tools";

/** The exit code of the start command when the daemon is missing or is not the expected one. */
export const MISSING_EXIT = 97;

/** How long checking, uploading and moving the daemon may take. */
const DEPLOY_MS = 120_000;

/** A daemon file from its bytes. */
export function daemonFile(bytes: Uint8Array): DaemonFile {
	return { bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
}

/** The daemon's file name: named by its content, as pi-env names a deployed daemon. */
export function daemonName(daemon: Pick<DaemonFile, "sha256">): string {
	return `pi-env-${daemon.sha256.slice(0, 32)}`;
}

/**
 * The command that starts the daemon for pi-env session `token`: a shell checks the file's SHA-256 and exits with
 * `MISSING_EXIT` when it is missing or another, else becomes the daemon (`exec`), so closing the stream ends it.
 * The token is the shell's argument, never part of the script.
 */
export function startCommand(daemon: Pick<DaemonFile, "sha256">, token: string): readonly string[] {
	if (!/^[0-9a-f]{64}$/.test(daemon.sha256)) throw new Error("boxd: a daemon's SHA-256 is 64 hex digits");
	if (!/^[0-9a-f]{1,64}$/.test(token)) throw new Error("boxd: a pi-env token is hex");
	const script = [
		`f="$HOME/${TOOLS_DIR}/${daemonName(daemon)}"`,
		`if [ ! -f "$f" ] || [ "$(sha256sum "$f" 2>/dev/null | cut -d' ' -f1)" != ${daemon.sha256} ]; then echo "pi-env is missing or changed" >&2; exit ${MISSING_EXIT}; fi`,
		`exec "$f" serve --token "$1"`,
	].join("\n");
	return ["sh", "-c", script, "pi-env", token];
}

/** The machine's architecture as pi-env names it; refused for one pi-env ships no daemon for. */
export async function machineArch(api: BoxdApi, id: string): Promise<"x64" | "arm64"> {
	const ran = await api.exec(id, "uname -sm", 30_000);
	const [system = "", arch = ""] = ran.stdout.trim().split(/\s+/);
	const named = ARCHES[arch];
	if (ran.exitCode !== 0 || system !== "Linux" || named === undefined)
		throw new Error(`boxd: pi-env has no daemon for this machine (${ran.stdout.trim() || ran.stderr.trim()})`);
	return named;
}

/**
 * Puts `daemon` on machine `id`, verified: uploaded to a new file beside its place, its SHA-256 checked there, then
 * moved into place. Older daemons in the folder are removed. Safe to repeat and to run beside another deploy.
 */
export async function deployDaemon(api: BoxdApi, id: string, daemon: DaemonFile): Promise<void> {
	const name = daemonName(daemon);
	const temporary = `${TOOLS_DIR}/.${name}.${randomBytes(6).toString("hex")}.tmp`;
	await api.write(id, temporary, daemon.bytes, 0o755);
	const script = [
		`t="$HOME/${temporary}"; d="$HOME/${TOOLS_DIR}"; f="$d/${name}"`,
		`if [ "$(sha256sum "$t" | cut -d' ' -f1)" != ${daemon.sha256} ]; then rm -f "$t"; echo "the upload of pi-env is corrupt" >&2; exit 1; fi`,
		`mv -f "$t" "$f"`,
		`for old in "$d"/pi-env-*; do [ "$old" = "$f" ] || rm -f "$old"; done`,
	].join("\n");
	const ran = await api.exec(id, script, DEPLOY_MS);
	if (ran.exitCode !== 0) throw new Error(`boxd: putting pi-env on the machine failed: ${ran.stderr.trim()}`);
}
