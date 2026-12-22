// The file namespace of a machine's environments (`RemoteExecutionEnv`'s `id`): equal ids see the same files. Shared
// by the server's connector and the worker's connections.

/** The file namespace of machine `machine`. */
export function filesOf(machine: string): string {
	return `boxd.machines:${machine}`;
}
