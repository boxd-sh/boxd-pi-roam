// The machine stand-in's members for copies and agents, as a machine with none: made by nobody known, no copy, no
// snapshot, every action refused. A test that needs them gives its own.

import { constant } from "@earendil-works/pi-roam/v1";

const refused = async (): Promise<never> => {
	throw new Error("not in this test");
};

export const COPIES_NONE = {
	madeBy: () => constant(null),
	copiedFrom: () => constant(null),
	snapshot: () => constant(null),
	saveSnapshot: refused,
	fork: refused,
	agentFork: refused,
	agentCreate: refused,
	agentSnapshot: refused,
	agentList: refused,
};
