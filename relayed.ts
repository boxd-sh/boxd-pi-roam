// A pi-env connection's byte stream through the server's relay, for the server's own connections and a worker's
// alike. Imports only Node and types, so both facets use it.

import { connect } from "node:net";
import type { Transport, TransportEvents } from "@earendil-works/pi-roam/v1/worker";

/** Where a connection reaches a machine: the relay's socket and the holder's ticket. */
export type RelayTarget = { readonly socket: string; readonly ticket: string };

/** The longest first line a connection sends or gets: a ticket (64), a space and a token (64). */
export const LINE_MAX = 200;

/** A pi-env connection's byte stream through the server's relay at `target`, for the pi-env session `token`. */
export function relayed(target: RelayTarget, token: string, events: TransportEvents): Promise<Transport> {
	return new Promise((resolve, reject) => {
		const socket = connect(target.socket);
		let answer = Buffer.alloc(0);
		let open = false;
		const transport: Transport = {
			write: (data) => {
				socket.write(data);
			},
			close: () => {
				socket.end();
			},
		};
		socket.on("connect", () => socket.write(`${target.ticket} ${token}\n`));
		socket.on("data", (chunk: Buffer) => {
			if (open) return events.data(chunk);
			answer = Buffer.concat([answer, chunk]);
			const end = answer.indexOf("\n");
			if (end < 0) {
				if (answer.length > LINE_MAX) socket.destroy(new Error("an answer too long"));
				return;
			}
			const line = answer.subarray(0, end).toString("utf8");
			if (line !== "ok") {
				socket.destroy();
				return reject(new Error(`boxd: the server could not open the machine (${line.replace(/^error /, "")})`));
			}
			open = true;
			resolve(transport);
			const rest = answer.subarray(end + 1);
			if (rest.length > 0) events.data(rest);
		});
		socket.on("error", (error) => {
			if (open) events.end(`the connection through the server failed: ${error.message}`);
			else reject(new Error(`boxd: the server's relay can't be reached: ${error.message}`));
		});
		socket.on("close", () => {
			if (open) events.end("the connection through the server closed");
			else reject(new Error("boxd: the server's relay closed the connection"));
		});
	});
}
