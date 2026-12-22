// What the plugin asks of boxd, and its one implementation over the boxd TypeScript SDK (`@boxd-sh/sdk`). Server code
// only: the API key lives in the client this file makes, in the server's memory, and never leaves it. Every call has a
// time limit, and every failure becomes a `BoxdProblem` whose code says what the person can do about it.

import {
	APIConnectionError,
	APIStatusError,
	AuthenticationError,
	Boxd,
	ConflictError,
	NotFoundError,
	PermissionDeniedError,
	RateLimitError,
} from "@boxd-sh/sdk";

/** A boxd machine as the plugin needs it. */
export type BoxdMachineInfo = {
	readonly id: string;
	readonly name: string;
	/** `running`, `suspended`, `hibernated`, `stopped`, `starting`, `pending`, `failed`, `destroyed`, ... */
	readonly status: string;
	readonly region: string;
	readonly isolated: boolean;
	readonly labels: Readonly<Record<string, string>>;
	/** Seconds idle before boxd hibernates it; 0: never. */
	readonly hibernateAfter: number;
	/** Its vCPUs (0: not known). */
	readonly vcpu: number;
};

/**
 * A machine's default route: its main HTTPS address (`https://<domain>`), the port it reaches (`auto`: the one boxd
 * finds listening), and whether a visitor must be signed in to boxd first (its own setting or the org's default).
 */
export type BoxdRoute = {
	readonly domain: string;
	readonly port: number;
	readonly auto: boolean;
	readonly signIn: boolean;
};

/** A command's result. */
export type BoxdExecResult = { readonly exitCode: number; readonly stdout: string; readonly stderr: string };

/** A long-lived command with its stdin, stdout and stderr: `streamExec` without a terminal. */
export type BoxdStream = {
	readonly stdout: AsyncIterable<Uint8Array>;
	readonly stderr: AsyncIterable<Uint8Array>;
	write(data: Uint8Array): void;
	/** Closes stdin: the command sees end of input. */
	end(): void;
	/** Cancels the command: boxd ends its process group. Safe to call twice. */
	close(): void;
	/** The exit code; rejects when the stream failed. */
	wait(): Promise<number>;
};

/** What a new machine is made with. */
export type BoxdCreate = {
	readonly name: string;
	readonly labels: Readonly<Record<string, string>>;
	readonly vcpu: number;
	readonly memory: string;
	/** Seconds idle before boxd hibernates it; 0: never. */
	readonly hibernateAfter: number;
	/** Seconds until boxd deletes it; none: never. */
	readonly deleteAfter?: number;
};

/** What a fork is made with: its name and labels (merged over the source's), and its delete-after (0: none). */
export type BoxdFork = {
	readonly name: string;
	readonly labels: Readonly<Record<string, string>>;
	/** Seconds until boxd deletes it; 0: never (not the source's timer). */
	readonly deleteAfter: number;
};

/** What a machine made from a snapshot is made with: the snapshot's name, the machine's name and labels. */
export type BoxdRestore = {
	readonly snapshot: string;
	readonly name: string;
	readonly labels: Readonly<Record<string, string>>;
	/** Seconds until boxd deletes it; none: never. */
	readonly deleteAfter?: number;
};

/** A snapshot of the org: its name, status (`pending`, `ready`, ...), size and when it was first saved (ms). */
export type BoxdSnapshot = {
	readonly id: string;
	readonly name: string;
	readonly status: string;
	readonly sizeBytes: number;
	readonly createdAt: number;
	/** `local`, or `archived` (machines can't be made from it until it is local again). */
	readonly storage: string;
};

/** boxd for one account: its key, org and region. */
export type BoxdApi = {
	get(id: string): Promise<BoxdMachineInfo>;
	/** The org's machines in the region, those with every label of `labels` when given. */
	list(labels?: Readonly<Record<string, string>>): Promise<BoxdMachineInfo[]>;
	/** Makes an isolated machine; its idle hibernation is set apart (`setHibernateAfter`). */
	create(params: BoxdCreate): Promise<BoxdMachineInfo>;
	/** Forks machine `id`, isolated whatever the source is. Its memory, disk and running programs come along. */
	fork(id: string, params: BoxdFork): Promise<BoxdMachineInfo>;
	/** Makes an isolated machine from a snapshot (its size is the snapshot's). */
	restore(params: BoxdRestore): Promise<BoxdMachineInfo>;
	/** The org's snapshots in the region. */
	snapshots(): Promise<BoxdSnapshot[]>;
	/** One snapshot by name. */
	snapshot(name: string): Promise<BoxdSnapshot>;
	/** Saves a snapshot of running machine `id` under `name`; it answers before the snapshot is ready. */
	saveSnapshot(id: string, name: string): Promise<BoxdSnapshot>;
	deleteSnapshot(name: string): Promise<void>;
	wake(id: string): Promise<void>;
	start(id: string): Promise<void>;
	hibernate(id: string): Promise<void>;
	/** Sets the seconds idle before boxd hibernates the machine; 0: never. */
	setHibernateAfter(id: string, seconds: number): Promise<void>;
	delete(id: string): Promise<void>;
	/** Waits until the machine runs and answers a command. */
	waitUntilReady(id: string, timeoutMs: number): Promise<BoxdMachineInfo>;
	exec(id: string, command: string, timeoutMs: number): Promise<BoxdExecResult>;
	/** Writes `bytes` to `path` with `mode`, parents made. */
	write(id: string, path: string, bytes: Uint8Array, mode: number): Promise<void>;
	/** Starts `argv` with plain pipes, no terminal. */
	stream(id: string, argv: readonly string[]): BoxdStream;
	/** The machine's default route (its main address). */
	route(id: string): Promise<BoxdRoute>;
	/** Points the machine's default route at `port`, or back to finding the port itself (`auto`). */
	setRoutePort(id: string, port: number | "auto"): Promise<void>;
	close(): Promise<void>;
};

/** Where an account's machines are. */
export type BoxdPlace = { readonly org: string; readonly region: string };

/** What kind of failure a boxd call had: what the person reads is chosen by it (`messages.ts`). */
export type ProblemCode =
	| "badKey"
	| "noAccess"
	| "notFound"
	| "unreachable"
	| "rateLimited"
	| "timedOut"
	| "conflict"
	| "refused"
	| "machineGone"
	| "machineFailed"
	| "daemon"
	| "unknown";

/** A boxd call that failed: its code and the SDK's own words as details (never a credential). */
export class BoxdProblem extends Error {
	readonly code: ProblemCode;
	readonly details: string;
	constructor(code: ProblemCode, details: string) {
		super(`boxd: ${code}: ${details}`);
		this.code = code;
		this.details = details;
	}
}

/** The longest a call that changes or reads one machine may take. */
export const CALL_MS = 60_000;

/** The longest a create may take before it counts as failed (it may still finish: a retry finds it by its label). */
export const CREATE_MS = 180_000;

/** The `BoxdApi` of an account over the SDK. `baseURL` only for tests against another boxd. */
export function sdkApi(key: string, place: BoxdPlace, baseURL?: string): BoxdApi {
	// The SDK reads a blank key as none and falls back to the environment's credentials: never here.
	if (key.trim() === "") throw new BoxdProblem("badKey", "no API key");
	// No retries inside the SDK: a create retried after a lost answer could make a second machine. The plugin retries
	// what is safe to retry, and finds a create it lost by the machine's label.
	const boxd = new Boxd({
		apiKey: key,
		...(place.region === "" ? {} : { region: place.region }),
		...(baseURL === undefined ? {} : { baseURL }),
		// The SDK's own deadline is the longest call's (a create): `call` gives every other call its shorter limit.
		timeout: CREATE_MS,
		maxRetries: 0,
	});
	const org = place.org === "" ? {} : { org: place.org };
	const machines = boxd.machines;
	return {
		get: (id) => call(async () => infoOf(await machines.get(id))),
		list: (labels) =>
			call(async () =>
				(await machines.list({ ...org, ...(labels === undefined ? {} : { labels: { ...labels } }) })).map(infoOf),
			),
		create: (params) =>
			call(
				async () =>
					infoOf(
						await machines.create({
							...org,
							name: params.name,
							labels: { ...params.labels },
							isolated: true,
							config: {
								vcpu: params.vcpu,
								memory: params.memory,
								// Only the idle hibernation: standby would freeze a long command mid-way.
								autoSuspendTimeout: 0,
							},
							...(params.deleteAfter === undefined ? {} : { deleteAfter: params.deleteAfter }),
						}),
					),
				CREATE_MS,
			),
		fork: (id, params) =>
			call(
				async () =>
					infoOf(
						await machines.fork(id, {
							name: params.name,
							labels: { ...params.labels },
							// One-way at boxd: a fork of an isolated machine is isolated anyway.
							isolated: true,
							deleteAfter: params.deleteAfter,
						}),
					),
				CREATE_MS,
			),
		restore: (params) =>
			call(
				async () =>
					infoOf(
						await machines.create({
							...org,
							fromSnapshot: params.snapshot,
							name: params.name,
							labels: { ...params.labels },
							isolated: true,
							...(params.deleteAfter === undefined ? {} : { deleteAfter: params.deleteAfter }),
						}),
					),
				CREATE_MS,
			),
		snapshots: () => call(async () => (await boxd.snapshots.list(org)).map(snapshotOf)),
		snapshot: (name) => call(async () => snapshotOf(await boxd.snapshots.get(name, org))),
		saveSnapshot: (id, name) =>
			call(async () => {
				const saved = await boxd.snapshots.create(id, name);
				return {
					id: saved.id,
					name: saved.name,
					status: saved.status,
					sizeBytes: 0,
					createdAt: Date.now(),
					storage: "local",
				};
			}, CREATE_MS),
		deleteSnapshot: (name) => call(() => boxd.snapshots.delete(name, org)),
		wake: (id) => call(() => machines.wake(id)),
		start: (id) => call(() => machines.start(id)),
		hibernate: (id) => call(() => machines.hibernate(id)),
		setHibernateAfter: (id, seconds) => call(() => machines.setAutoHibernateTimeout(id, seconds)),
		delete: (id) => call(() => machines.delete(id)),
		waitUntilReady: (id, timeoutMs) =>
			call(async () => infoOf(await machines.waitUntilReady(id, { timeout: timeoutMs })), timeoutMs + 5_000),
		exec: (id, command, timeoutMs) =>
			call(async () => {
				const result = await machines.exec(id, { command, timeout: timeoutMs });
				return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr };
			}, timeoutMs + 5_000),
		write: (id, path, bytes, mode) =>
			call(async () => {
				await machines.fs.write(id, path, bytes, { mode });
			}),
		stream: (id, argv) => machines.streamExec(id, { command: [...argv] }),
		route: (id) =>
			call(async () => {
				const main = (await machines.proxies.list(id)).find((route) => route.isDefault);
				if (main === undefined) throw new BoxdProblem("notFound", "the machine has no main address");
				return { domain: main.domain, port: main.port, auto: main.portMode === "auto", signIn: main.auth };
			}),
		setRoutePort: (id, port) => call(() => machines.proxies.setPort(id, port)),
		close: () => boxd.close(),
	};
}

/** A machine as the SDK answers it, as the plugin keeps it. */
function infoOf(machine: {
	id: string;
	name: string;
	status: string;
	region: string | null;
	networking: { isolated: boolean };
	labels: Record<string, string>;
	idle: { hibernateAfter: number };
	resources?: { vcpu: number };
}): BoxdMachineInfo {
	return {
		id: machine.id,
		name: machine.name,
		status: machine.status,
		region: machine.region ?? "",
		isolated: machine.networking.isolated,
		labels: { ...machine.labels },
		hibernateAfter: machine.idle.hibernateAfter,
		vcpu: machine.resources?.vcpu ?? 0,
	};
}

/** A snapshot as the SDK answers it, as the plugin keeps it. */
function snapshotOf(snapshot: {
	id: string;
	name: string;
	status: string;
	sizeBytes: number;
	createdAt: Date | null;
	storage: string;
}): BoxdSnapshot {
	return {
		id: snapshot.id,
		name: snapshot.name,
		status: snapshot.status,
		sizeBytes: snapshot.sizeBytes,
		createdAt: snapshot.createdAt?.getTime() ?? 0,
		storage: snapshot.storage,
	};
}

/** Runs one SDK call within `ms`, its failure as a `BoxdProblem`. */
export async function call<T>(run: () => Promise<T>, ms = CALL_MS): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new BoxdProblem("timedOut", `no answer from boxd within ${ms / 1000} s`)), ms);
	});
	try {
		return await Promise.race([run(), late]);
	} catch (error) {
		throw problemOf(error);
	} finally {
		clearTimeout(timer);
	}
}

/** Any failure as a `BoxdProblem`, classified by the SDK's error classes. */
export function problemOf(error: unknown): BoxdProblem {
	if (error instanceof BoxdProblem) return error;
	const details = scrub(error instanceof Error ? error.message : String(error));
	// Subclasses first: a region not enabled is a permission refusal, an outdated agent a conflict.
	if (error instanceof AuthenticationError) return new BoxdProblem("badKey", details);
	if (error instanceof PermissionDeniedError) return new BoxdProblem("noAccess", details);
	if (error instanceof NotFoundError) return new BoxdProblem("notFound", details);
	if (error instanceof ConflictError) return new BoxdProblem("conflict", details);
	if (error instanceof RateLimitError) return new BoxdProblem("rateLimited", details);
	// A call cut off by its deadline: it may still finish at boxd, so it is a passing failure, never a refusal.
	if (/deadline exceeded|timed out|timeout/i.test(details)) return new BoxdProblem("timedOut", details);
	if (error instanceof APIConnectionError) return new BoxdProblem("unreachable", details);
	if (error instanceof APIStatusError) return new BoxdProblem("refused", details);
	return new BoxdProblem("unknown", details);
}

/** Text with anything that looks like a boxd key replaced, so no message ever carries one. */
export function scrub(text: string): string {
	return text.replace(/bxd_[A-Za-z0-9_-]+/g, "bxd_…").slice(0, 2000);
}
