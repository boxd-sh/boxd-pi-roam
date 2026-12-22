// The preview's gate on the fake boxd's machines: answers the commands `gate.ts` runs (its probe, its install, its
// stop) from what the machine has, and takes the files `ensureGate` uploads. Every other command goes to `other`.

import { createHash } from "node:crypto";
import type { BoxdExecResult } from "../boxd-api.ts";
import type { FakeBoxd } from "./fake-boxd.ts";

/** One machine's gate: its file's SHA-256, its settings and unit as written, whether it runs. */
export type FakeGate = {
	gate: string;
	config: string;
	unit: string;
	active: boolean;
	starts: number;
	/** Whether Node listens yet (none: as it runs); just after a boot systemd says active before it does. */
	listening?: boolean;
	/** How often Pi waited for it to listen. */
	waits?: number;
};

const sha = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

/** Each machine's gate, by boxd id, and the `onExec` that keeps them. */
export function fakeGates(
	boxd: FakeBoxd,
	other: (id: string, command: string) => BoxdExecResult,
): { gates: Map<string, FakeGate>; onExec: (id: string, command: string) => BoxdExecResult } {
	const gates = new Map<string, FakeGate>();
	const of = (id: string) => {
		let found = gates.get(id);
		if (found === undefined) {
			found = { gate: "", config: "", unit: "", active: false, starts: 0 };
			gates.set(id, found);
		}
		return found;
	};
	const ok = (stdout = ""): BoxdExecResult => ({ exitCode: 0, stdout, stderr: "" });
	const onExec = (id: string, command: string): BoxdExecResult => {
		if (command.includes('echo "node=')) {
			const gate = of(id);
			const name = boxd.machines.get(id)?.name ?? "";
			return ok(
				[
					"node=/usr/local/bin/node",
					`host=${name}`,
					"home=/home/boxd",
					"user=boxd",
					`gate=${gate.gate}`,
					`config=${gate.config === "" ? "" : sha(gate.config)}`,
					`unit=${gate.unit === "" ? "" : sha(gate.unit)}`,
					`active=${gate.active ? "active" : "inactive"}`,
					`listening=${(gate.listening ?? gate.active) ? 1 : 0}`,
					"",
				].join("\n"),
			);
		}
		if (command.includes("systemctl enable boxd-pi-gate.service")) {
			const gate = of(id);
			for (const [key, bytes] of [...boxd.files]) {
				if (!key.startsWith(`${id}:`)) continue;
				if (key.includes("/.boxd-pi-gate-")) gate.gate = sha(bytes);
				else if (key.includes("/.config.")) gate.config = new TextDecoder().decode(bytes);
				else if (key.includes("/.unit.")) gate.unit = new TextDecoder().decode(bytes);
				else continue;
				boxd.files.delete(key);
			}
			if (command.includes("systemctl restart")) gate.starts++;
			gate.active = true;
			gate.waits = (gate.waits ?? 0) + 1;
			delete gate.listening;
			return ok();
		}
		if (command.includes("disable --now boxd-pi-gate.service")) {
			const had = (gates.get(id)?.unit ?? "") !== "";
			gates.delete(id);
			return ok(had ? "boxd-pi-gate-was-there\n" : "");
		}
		return other(id, command);
	};
	return { gates, onExec };
}

/** The SHA-256 of the key a machine's gate is set to (`""`: none). */
export function gateHash(gates: Map<string, FakeGate>, id: string): string {
	const config = gates.get(id)?.config ?? "";
	return config === "" ? "" : (JSON.parse(config) as { hash: string }).hash;
}
