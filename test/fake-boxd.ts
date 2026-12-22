// A fake boxd for unit tests: machines in memory, commands answered by a handler, and streams whose stdout the test
// feeds and whose stdin it reads. Counts every call, so a test can pin "created once".

import type {
	BoxdApi,
	BoxdCreate,
	BoxdExecResult,
	BoxdFork,
	BoxdMachineInfo,
	BoxdRestore,
	BoxdRoute,
	BoxdSnapshot,
	BoxdStream,
} from "../boxd-api.ts";
import { BoxdProblem } from "../boxd-api.ts";

/** A byte queue read as an async iterable, as the SDK's stdout is. */
export class Queue implements AsyncIterable<Uint8Array> {
	#items: Uint8Array[] = [];
	#waiting: ((r: IteratorResult<Uint8Array>) => void) | undefined;
	#closed = false;
	#error: unknown;
	push(chunk: Uint8Array | string): void {
		const bytes = typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk;
		if (this.#waiting) {
			const w = this.#waiting;
			this.#waiting = undefined;
			w({ value: bytes, done: false });
		} else this.#items.push(bytes);
	}
	close(): void {
		this.#closed = true;
		this.#waiting?.({ value: undefined, done: true });
		this.#waiting = undefined;
	}
	fail(error: unknown): void {
		this.#error = error;
		this.close();
	}
	[Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
		return {
			next: () => {
				const item = this.#items.shift();
				if (item !== undefined) return Promise.resolve({ value: item, done: false });
				if (this.#error !== undefined) return Promise.reject(this.#error);
				if (this.#closed) return Promise.resolve({ value: undefined, done: true });
				return new Promise((resolve) => {
					this.#waiting = resolve;
				});
			},
		};
	}
}

/** A stream the test drives: `stdout`/`stderr` to feed, `written` what the client wrote, `exit` to end it. */
export class FakeStream implements BoxdStream {
	readonly argv: readonly string[];
	readonly stdout = new Queue();
	readonly stderr = new Queue();
	readonly written: Uint8Array[] = [];
	ended = false;
	closed = false;
	#exit = Promise.withResolvers<number>();
	constructor(argv: readonly string[]) {
		this.argv = argv;
		this.#exit.promise.catch(() => undefined);
	}
	write(data: Uint8Array): void {
		this.written.push(data);
	}
	end(): void {
		this.ended = true;
	}
	close(): void {
		this.closed = true;
		this.stdout.close();
		this.stderr.close();
		this.#exit.resolve(-1);
	}
	wait(): Promise<number> {
		return this.#exit.promise;
	}
	/** Ends the command with `code`. */
	exit(code: number): void {
		this.stdout.close();
		this.stderr.close();
		this.#exit.resolve(code);
	}
}

/** The fake: see the file's head. */
export class FakeBoxd implements BoxdApi {
	readonly machines = new Map<string, BoxdMachineInfo>();
	readonly calls: string[] = [];
	readonly streams: FakeStream[] = [];
	/** Answers `exec`; by default every command succeeds with no output. */
	onExec: (id: string, command: string) => BoxdExecResult = () => ({ exitCode: 0, stdout: "", stderr: "" });
	/** Starts a stream; by default the test drives it. */
	onStream: (stream: FakeStream) => void = () => {};
	/** Fails the next call of a name with this error once. */
	failNext = new Map<string, unknown>();
	#next = 1;
	closed = false;

	#call(name: string): void {
		this.calls.push(name);
		const error = this.failNext.get(name);
		if (error !== undefined) {
			this.failNext.delete(name);
			throw error;
		}
	}
	count(name: string): number {
		return this.calls.filter((c) => c === name).length;
	}
	add(machine: Partial<BoxdMachineInfo> & { id: string }): BoxdMachineInfo {
		const full: BoxdMachineInfo = {
			name: `m-${machine.id}`,
			status: "running",
			region: "nyc",
			isolated: true,
			labels: {},
			hibernateAfter: 600,
			vcpu: 2,
			...machine,
		};
		this.machines.set(full.id, full);
		return full;
	}
	async get(id: string): Promise<BoxdMachineInfo> {
		this.#call("get");
		const found = this.machines.get(id);
		if (found === undefined) throw new BoxdProblem("notFound", `no machine ${id}`);
		return found;
	}
	async list(labels?: Readonly<Record<string, string>>): Promise<BoxdMachineInfo[]> {
		this.#call("list");
		return [...this.machines.values()].filter((m) =>
			Object.entries(labels ?? {}).every(([k, v]) => m.labels[k] === v),
		);
	}
	async create(params: BoxdCreate): Promise<BoxdMachineInfo> {
		this.#call("create");
		if ([...this.machines.values()].some((m) => m.name === params.name))
			throw new BoxdProblem("conflict", `name ${params.name} taken`);
		// As boxd does: a new machine has the default idle hibernation until it is set apart.
		return this.add({
			id: `id-${this.#next++}`,
			name: params.name,
			labels: { ...params.labels },
			hibernateAfter: 14_400,
		});
	}
	/** The forks made, with what they were made with. */
	readonly forks: { readonly source: string; readonly params: BoxdFork }[] = [];
	async fork(id: string, params: BoxdFork): Promise<BoxdMachineInfo> {
		this.#call("fork");
		const source = this.machines.get(id);
		if (source === undefined) throw new BoxdProblem("notFound", `no machine ${id}`);
		if ([...this.machines.values()].some((m) => m.name === params.name))
			throw new BoxdProblem("conflict", `name ${params.name} taken`);
		this.forks.push({ source: id, params });
		// As boxd does: the source's labels with the given ones merged over them; the source's status is untouched.
		return this.add({
			id: `id-${this.#next++}`,
			name: params.name,
			labels: { ...source.labels, ...params.labels },
			hibernateAfter: source.hibernateAfter,
			isolated: true,
			vcpu: source.vcpu,
		});
	}
	/** The org's snapshots, by name. */
	readonly snapshotsByName = new Map<string, BoxdSnapshot & { readonly labels: Readonly<Record<string, string>> }>();
	readonly restores: BoxdRestore[] = [];
	async restore(params: BoxdRestore): Promise<BoxdMachineInfo> {
		this.#call("restore");
		const snapshot = this.snapshotsByName.get(params.snapshot);
		if (snapshot === undefined) throw new BoxdProblem("notFound", `no snapshot ${params.snapshot}`);
		if ([...this.machines.values()].some((m) => m.name === params.name))
			throw new BoxdProblem("conflict", `name ${params.name} taken`);
		this.restores.push(params);
		return this.add({
			id: `id-${this.#next++}`,
			name: params.name,
			labels: { ...snapshot.labels, ...params.labels },
			hibernateAfter: 14_400,
		});
	}
	async snapshots(): Promise<BoxdSnapshot[]> {
		this.#call("snapshots");
		return [...this.snapshotsByName.values()];
	}
	async snapshot(name: string): Promise<BoxdSnapshot> {
		this.#call("snapshot");
		const found = this.snapshotsByName.get(name);
		if (found === undefined) throw new BoxdProblem("notFound", `no snapshot ${name}`);
		return found;
	}
	/** How many reads a new snapshot stays `pending` for (then `ready`). */
	snapshotReadsPending = 1;
	async saveSnapshot(id: string, name: string): Promise<BoxdSnapshot> {
		this.#call("saveSnapshot");
		const source = this.machines.get(id);
		if (source === undefined) throw new BoxdProblem("notFound", `no machine ${id}`);
		if (source.status !== "running") throw new BoxdProblem("conflict", "the machine is not running");
		let reads = this.snapshotReadsPending;
		const saved = {
			id: `snap-${this.#next++}`,
			name,
			sizeBytes: 1_000_000,
			createdAt: Date.now(),
			storage: "local",
			labels: { ...source.labels },
			get status() {
				return reads-- > 0 ? "pending" : "ready";
			},
		};
		this.snapshotsByName.set(name, saved);
		return { ...saved, status: "pending" };
	}
	async deleteSnapshot(name: string): Promise<void> {
		this.#call("deleteSnapshot");
		this.snapshotsByName.delete(name);
	}
	async wake(id: string): Promise<void> {
		this.#call("wake");
		this.#set(id, "running");
	}
	async start(id: string): Promise<void> {
		this.#call("start");
		this.#set(id, "running");
	}
	async hibernate(id: string): Promise<void> {
		this.#call("hibernate");
		this.#set(id, "hibernated");
	}
	async setHibernateAfter(id: string, seconds: number): Promise<void> {
		this.#call("setHibernateAfter");
		const found = this.machines.get(id);
		if (found !== undefined) this.machines.set(id, { ...found, hibernateAfter: seconds });
	}
	async delete(id: string): Promise<void> {
		this.#call("delete");
		this.machines.delete(id);
	}
	async waitUntilReady(id: string): Promise<BoxdMachineInfo> {
		this.#call("waitUntilReady");
		return this.get(id);
	}
	async exec(id: string, command: string): Promise<BoxdExecResult> {
		this.#call("exec");
		return this.onExec(id, command);
	}
	readonly files = new Map<string, Uint8Array>();
	async write(id: string, path: string, bytes: Uint8Array): Promise<void> {
		this.#call("write");
		this.files.set(`${id}:${path}`, bytes);
	}
	stream(_id: string, argv: readonly string[]): BoxdStream {
		this.calls.push("stream");
		const stream = new FakeStream(argv);
		this.streams.push(stream);
		queueMicrotask(() => this.onStream(stream));
		return stream;
	}
	/** Each machine's default route, as `route` answers it (made on first read: port 8000, found by boxd, open). */
	readonly routes = new Map<string, BoxdRoute>();
	async route(id: string): Promise<BoxdRoute> {
		this.#call("route");
		const found = this.machines.get(id);
		if (found === undefined) throw new BoxdProblem("notFound", `no machine ${id}`);
		const route = this.routes.get(id) ?? {
			domain: `${found.name}.nyc.boxd.sh`,
			port: 8000,
			auto: true,
			signIn: false,
		};
		this.routes.set(id, route);
		return route;
	}
	async setRoutePort(id: string, port: number | "auto"): Promise<void> {
		this.#call("setRoutePort");
		const route = await this.route(id);
		this.calls.pop();
		this.routes.set(id, port === "auto" ? { ...route, auto: true, port: 8000 } : { ...route, auto: false, port });
	}
	async close(): Promise<void> {
		this.closed = true;
	}
	#set(id: string, status: string): void {
		const found = this.machines.get(id);
		if (found !== undefined) this.machines.set(id, { ...found, status });
	}
}

/** A pi-env frame's bytes: its length, type, id, JSON and payload. */
export function frame(type: number, id: number, json: object = {}, payload = new Uint8Array()): Uint8Array {
	const body = new TextEncoder().encode(JSON.stringify(json));
	const out = new Uint8Array(4 + 1 + 4 + 4 + body.length + payload.length);
	const view = new DataView(out.buffer);
	view.setUint32(0, out.length - 4);
	view.setUint8(4, type);
	view.setUint32(5, id);
	view.setUint32(9, body.length);
	out.set(body, 13);
	out.set(payload, 13 + body.length);
	return out;
}
