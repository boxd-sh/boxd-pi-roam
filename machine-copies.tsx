// The boxd machine's Settings parts for copies, for Edit: who made it (an agent, with its session), what it is a copy
// of and what still listens in it; Fork this machine (asked first: what comes along, the delete-after, and for a
// machine Pi didn't make that the fork is isolated); and Save a snapshot (its name, what a snapshot holds, its progress).

import { Button, Field, Input, Stack, Text } from "@earendil-works/elanor-react";
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	RowHeading,
	type ThingSettingsProps,
	useAction,
	useLinks,
	useMessages,
	useTargetNames,
	useWatch,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import type { BoxdMachine, CopiedFrom, MadeBy, MadeMachine, SnapshotSave } from "./contract.ts";
import { messages } from "./messages.ts";

type Edit = NonNullable<ThingSettingsProps<typeof BoxdMachine>["held"]["can"]["edit"]>;

/** Who made the machine and what it is a copy of. */
export function MadeLines({ edit }: { readonly edit: Edit }) {
	const madeBy = useWatch(edit.madeBy);
	const copied = useWatch(edit.copiedFrom);
	return (
		<>
			{madeBy?.kind === "agent" ? <AgentLine madeBy={madeBy} /> : null}
			{copied === null || copied === undefined ? null : <CopiedLines copied={copied} />}
		</>
	);
}

function AgentLine({ madeBy }: { readonly madeBy: Extract<MadeBy, { kind: "agent" }> }) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const session = madeBy.session as WorkspaceId;
	const names = useTargetNames({ workspaces: [session] });
	const name = names.workspaces.get(session)?.name;
	return (
		<Text data-boxd-made-by="agent">
			{t("madeByAgent")} {t("madeByAgentIn")}{" "}
			<a href={links.href({ kind: "workspace", workspace: session })}>{name ?? session}</a>
		</Text>
	);
}

function CopiedLines({ copied }: { readonly copied: CopiedFrom }) {
	const { t } = useMessages(messages);
	const open = copied.listening?.filter((one) => !one.loopback).map((one) => String(one.port)) ?? [];
	const inside = copied.listening?.filter((one) => one.loopback).map((one) => String(one.port)) ?? [];
	return (
		<Stack data-boxd-copied={copied.kind} gap="xxSmall">
			<Text>{copied.kind === "fork" ? t("copiedFork", copied.name) : t("copiedSnapshot", copied.name)}</Text>
			<Text data-boxd-copied-settings>
				{copied.hibernateAfterMinutes === 0
					? t("neverHibernates")
					: t("hibernatesAfter", String(copied.hibernateAfterMinutes))}
				{copied.deleteAfterHours === null ? "" : ` · ${t("deletesAfter", String(copied.deleteAfterHours))}`}
			</Text>
			{copied.closed ? <Text data-boxd-copied-closed>{t("copiedClosed")}</Text> : null}
			{copied.listening === null ? null : open.length === 0 ? (
				<Text color="secondary" data-boxd-copied-nothing>
					{inside.length === 0 ? t("copiedNothing") : t("copiedLoopback", inside.join(", "))}
				</Text>
			) : (
				<Text data-boxd-copied-listening={open.join(",")}>
					{copied.closed ? t("copiedListeningOnly", open.join(", ")) : t("copiedListening", open.join(", "))}
				</Text>
			)}
		</Stack>
	);
}

/** Fork this machine: see the file's head. */
export function ForkSection({
	edit,
	attached,
	name,
}: {
	readonly edit: Edit;
	readonly attached: boolean;
	readonly name: string;
}) {
	const { t } = useMessages(messages);
	const forking = useAction(edit);
	const [asking, setAsking] = useState<{ request: string } | undefined>();
	const [hours, setHours] = useState("");
	const [made, setMade] = useState<MadeMachine | undefined>();
	const deleteHours = hours.trim() === "" ? undefined : whole(hours, 1, 8_760);
	return (
		<Stack data-boxd-fork gap="small">
			<RowHeading>{t("fork")}</RowHeading>
			{asking === undefined ? (
				<Stack direction="row">
					<Button
						data-boxd-fork-start
						hierarchy="secondary"
						onClick={() => {
							setMade(undefined);
							// One request per question: a press again, or a lost answer, makes no second fork.
							setAsking({ request: crypto.randomUUID() });
						}}
					>
						{t("fork")}
					</Button>
				</Stack>
			) : (
				<Stack data-boxd-fork-ask gap="small">
					<Text>{t("forkTitle", name)}</Text>
					<Text>{t("forkText")}</Text>
					{attached ? <Text data-boxd-fork-attached>{t("forkAttached")}</Text> : null}
					<Field.Root invalid={deleteHours === null}>
						<Field.Label>{t("forkDeleteAfter")}</Field.Label>
						<Input
							data-boxd-fork-hours
							disabled={forking.pending}
							inputMode="numeric"
							onValueChange={(next: string) => setHours(next)}
							value={hours}
						/>
						<Field.Description>{t("forkDeleteAfterHint")}</Field.Description>
					</Field.Root>
					<Stack direction="row" gap="small">
						<Button
							data-boxd-fork-run
							disabled={forking.pending || deleteHours === null}
							onClick={() =>
								forking.run(async (ctx) => {
									const answer = await edit.fork(
										{
											request: asking.request,
											attached,
											...(deleteHours === undefined || deleteHours === null
												? {}
												: { deleteAfterHours: deleteHours }),
										},
										ctx,
									);
									setMade(answer);
									setAsking(undefined);
								})
							}
						>
							{forking.pending ? t("forking") : t("forkRun")}
						</Button>
						<Button
							data-boxd-fork-cancel
							disabled={forking.pending}
							hierarchy="secondary"
							onClick={() => setAsking(undefined)}
						>
							{t("previewCancel")}
						</Button>
					</Stack>
				</Stack>
			)}
			{made === undefined ? null : <Text data-boxd-fork-made>{t("forkMade", made.name)}</Text>}
			<ErrorLine text={forking.error} />
		</Stack>
	);
}

/** Save a snapshot: see the file's head. */
export function SnapshotSection({ edit, name }: { readonly edit: Edit; readonly name: string }) {
	const { t } = useMessages(messages);
	const saving = useAction(edit);
	const last = useWatch(edit.snapshot);
	const [typed, setTyped] = useState<string | undefined>();
	const shown = typed ?? defaultName(name);
	const valid = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(shown);
	return (
		<Stack data-boxd-snapshot-save gap="small">
			<RowHeading>{t("saveSnapshot")}</RowHeading>
			<Text>{t("snapshotSecrets")}</Text>
			<Field.Root invalid={!valid}>
				<Field.Label>{t("snapshotName")}</Field.Label>
				<Input
					autoComplete="off"
					data-boxd-snapshot-name
					disabled={saving.pending || last?.status === "saving"}
					onValueChange={(next: string) => setTyped(next)}
					value={shown}
				/>
				<Field.Description>{t("snapshotWakes")}</Field.Description>
			</Field.Root>
			<Stack direction="row">
				<Button
					data-boxd-snapshot-run
					disabled={saving.pending || !valid || last?.status === "saving"}
					onClick={() =>
						saving.run(async (ctx) => {
							await edit.saveSnapshot({ name: shown }, ctx);
							setTyped(undefined);
						})
					}
				>
					{t("saveSnapshot")}
				</Button>
			</Stack>
			{last === null || last === undefined ? null : <SnapshotProgress last={last} />}
			<ErrorLine text={saving.error} />
		</Stack>
	);
}

/** Where the last snapshot is: saving, with the seconds since it started; ready; failed. */
function SnapshotProgress({ last }: { readonly last: SnapshotSave }) {
	const { t } = useMessages(messages);
	const [now, setNow] = useState(Date.now());
	useEffect(() => {
		if (last.status !== "saving") return;
		const timer = setInterval(() => setNow(Date.now()), 1_000);
		return () => clearInterval(timer);
	}, [last.status]);
	const seconds = String(Math.max(0, Math.round((now - last.at) / 1000)));
	return (
		<Text aria-live="polite" data-boxd-snapshot-status={last.status}>
			{last.status === "saving"
				? t("snapshotSaving", last.name, seconds)
				: last.status === "ready"
					? t("snapshotReady", last.name)
					: `${t("snapshotFailed", last.name)} ${last.problem?.details ?? ""}`}
		</Text>
	);
}

/** A snapshot name to start from: the machine's name and the date and time. */
function defaultName(machine: string): string {
	const at = new Date();
	const two = (n: number) => String(n).padStart(2, "0");
	const stamp = `${at.getFullYear()}${two(at.getMonth() + 1)}${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}`;
	return `${machine || "machine"}-${stamp}`.slice(0, 63);
}

/** A whole number from `min` to `max` in `text`; `null` when it is none. */
function whole(text: string, min: number, max: number): number | null {
	const n = Number(text.trim());
	return text.trim() !== "" && Number.isInteger(n) && n >= min && n <= max ? n : null;
}
