// Looks for a secret in a process's environment and memory (Linux `/proc`), counting matches only: the secret itself is
// never printed. A test's process may read its own descendants' memory.

import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { join } from "node:path";

/** How many times `secret` (as UTF-8 and as UTF-16) appears in process `pid`'s environment and readable memory. */
export function occurrences(pid: number, secret: string): { readonly environ: number; readonly memory: number } {
	const environ = count(readFileSync(`/proc/${pid}/environ`), [Buffer.from(secret, "utf8")]);
	const needles = [Buffer.from(secret, "utf8"), Buffer.from(secret, "utf16le")];
	let memory = 0;
	const fd = openSync(`/proc/${pid}/mem`, "r");
	try {
		for (const line of readFileSync(`/proc/${pid}/maps`, "utf8").split("\n")) {
			const [range = "", perms = ""] = line.split(" ");
			if (!perms.startsWith("r") || line.includes("[vvar]") || line.includes("[vsyscall]")) continue;
			const [from, to] = range.split("-").map((hex) => Number.parseInt(hex, 16));
			if (from === undefined || to === undefined || !Number.isFinite(from) || !Number.isFinite(to)) continue;
			// Read in pieces that overlap by a needle's length, so a match across two pieces is seen once.
			const piece = 8 * 1024 * 1024;
			const overlap = needles[1]!.length;
			for (let at = from; at < to; at += piece - overlap) {
				const length = Math.min(piece, to - at);
				const buffer = Buffer.alloc(length);
				let read = 0;
				try {
					read = readSync(fd, buffer, 0, length, at);
				} catch {
					break;
				}
				memory += count(buffer.subarray(0, read), needles, at + length < to ? overlap : 0);
				if (at + length >= to) break;
			}
		}
	} finally {
		closeSync(fd);
	}
	return { environ, memory };
}

/** Matches of any needle in `buffer`, those starting in its last `skipTail` bytes left to the next piece. */
function count(buffer: Buffer, needles: readonly Buffer[], skipTail = 0): number {
	let n = 0;
	for (const needle of needles) {
		for (let at = buffer.indexOf(needle); at >= 0; at = buffer.indexOf(needle, at + 1)) {
			if (at < buffer.length - skipTail) n++;
		}
	}
	return n;
}

/** How many files below `dir` hold `secret` (as UTF-8); files over 64 MiB are skipped. Never says which bytes. */
export function filesHolding(dir: string, secret: string): number {
	const needle = Buffer.from(secret, "utf8");
	let n = 0;
	const walk = (folder: string) => {
		for (const entry of readdirSync(folder, { withFileTypes: true })) {
			const path = join(folder, entry.name);
			if (entry.isDirectory()) walk(path);
			else if (entry.isFile()) {
				try {
					if (statSync(path).size <= 64 * 1024 * 1024 && readFileSync(path).includes(needle)) n++;
				} catch {
					// A file gone meanwhile, or a socket: nothing to read.
				}
			}
		}
	};
	walk(dir);
	return n;
}
