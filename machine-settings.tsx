// The boxd machine's Settings part, for Edit: where it is (creating, ready, failed, deleted at boxd), its boxd facts,
// how it came, its settings, what wakes it, the last problem, Refresh and Try again; for Delete on boxd (Admin, a
// machine the plugin created) the delete, after its name is typed. It says that removing it from Pi keeps the machine
// at boxd. Then the parts other plugins add to every machine.

import { Button, Field, Input, Stack, Text } from "@earendil-works/elanor-react";
import {
	ErrorLine,
	RowHeading,
	type ThingSettingsProps,
	useAction,
	useMessages,
	useWatch,
} from "@earendil-works/pi-roam/v1/web";
import { MachineSettingsExtras } from "@earendil-works/pi-roam/v1/web/environments";
import { useState } from "react";
import type { BoxdMachine } from "./contract.ts";
import { ForkSection, MadeLines, SnapshotSection } from "./machine-copies.tsx";
import { messages } from "./messages.ts";
import { ProblemLine } from "./problem-line.tsx";

/** The Settings part: see the file's head. */
export function MachineSettings({ workspace, thing, readOnly, held }: ThingSettingsProps<typeof BoxdMachine>) {
	const { t } = useMessages(messages);
	const edit = held.can.edit;
	const remove = held.can.remove;
	const boxd = useWatch(edit?.boxd);
	const origin = useWatch(edit?.origin);
	const phase = useWatch(edit?.phase);
	const settings = useWatch(edit?.settings);
	const problem = useWatch(edit?.problem);
	const copied = useWatch(edit?.copiedFrom);
	const acting = useAction(edit);
	const deleting = useAction(remove);
	const [typed, setTyped] = useState("");
	if (edit === undefined || phase === undefined)
		return <MachineSettingsExtras machine={thing} readOnly={readOnly} workspace={workspace} />;
	// Deleted for good once boxd says so; a delete cut short leaves it deletable again.
	const gone = phase === "deleted" && boxd?.status === "destroyed";
	const phaseLine =
		phase === "creating"
			? copied?.kind === "snapshot"
				? `${t("phaseCreating")} ${t("snapshotSlow")}`
				: t("phaseCreating")
			: phase === "failed"
				? t("phaseFailed")
				: phase === "deleted"
					? t("phaseDeleted")
					: null;
	return (
		<>
			<Stack data-boxd-machine-settings data-boxd-phase={phase} gap="medium">
				<RowHeading>{t("machine")}</RowHeading>
				{phaseLine === null ? null : <Text data-boxd-phase-line>{phaseLine}</Text>}
				{boxd === null || boxd === undefined ? null : (
					<Text data-boxd-facts>
						{boxd.name} · {boxd.region || "-"} · {t("boxdStatus")}:{" "}
						<span data-boxd-status={boxd.status}>{boxd.status}</span>
					</Text>
				)}
				<Text data-boxd-origin={origin}>{origin === "created" ? t("created") : t("attached")}</Text>
				<MadeLines edit={edit} />
				{settings === null || settings === undefined ? null : (
					<Text data-boxd-created-settings>
						{t(`size${settings.size}`)} ·{" "}
						{settings.hibernateAfterMinutes === 0
							? t("neverHibernates")
							: t("hibernatesAfter", String(settings.hibernateAfterMinutes))}
						{settings.deleteAfterHours === undefined
							? ""
							: ` · ${t("deletesAfter", String(settings.deleteAfterHours))}`}
					</Text>
				)}
				{phase === "ready" ? (
					<Text color="secondary" data-boxd-wake-note>
						{t("wakeNote")}
					</Text>
				) : null}
				<ProblemLine problem={problem ?? null} />
				{readOnly ? null : (
					<Stack direction="row" gap="small" wrap="wrap">
						<Button
							data-boxd-refresh
							disabled={acting.pending || boxd === null}
							hierarchy="secondary"
							onClick={() => acting.run((ctx) => edit.refresh(ctx))}
						>
							{t("refresh")}
						</Button>
						{phase === "failed" ? (
							<Button
								data-boxd-retry
								disabled={acting.pending}
								onClick={() => acting.run((ctx) => edit.retryCreate(ctx))}
							>
								{t("retryCreate")}
							</Button>
						) : null}
					</Stack>
				)}
				<ErrorLine text={acting.error} />
				{readOnly || phase !== "ready" || boxd === null || boxd === undefined ? null : (
					<>
						<ForkSection attached={origin !== "created"} edit={edit} name={boxd.name} />
						<SnapshotSection edit={edit} name={boxd.name} />
					</>
				)}
				<Text color="secondary">
					{gone
						? t("removeDeleted")
						: origin === "created" && remove !== undefined
							? t("removeKeepsCreated")
							: t("removeKeeps")}
				</Text>
				{readOnly ||
				remove === undefined ||
				origin !== "created" ||
				boxd === null ||
				boxd === undefined ||
				gone ? null : (
					<Stack data-boxd-delete gap="small">
						<RowHeading>{t("deleteOnBoxd")}</RowHeading>
						<Text>{t("deleteHint", boxd.name)}</Text>
						<Field.Root>
							<Field.Label>{t("deleteName")}</Field.Label>
							<Input
								autoComplete="off"
								data-boxd-delete-name
								disabled={deleting.pending}
								onValueChange={(next: string) => setTyped(next)}
								value={typed}
							/>
						</Field.Root>
						<Stack direction="row">
							<Button
								data-boxd-delete-run
								disabled={deleting.pending || typed.trim() !== boxd.name}
								hierarchy="secondary"
								semantic="negative"
								onClick={() => deleting.run((ctx) => remove.deleteOnBoxd({ name: typed.trim() }, ctx))}
							>
								{deleting.pending ? t("deleting") : t("deleteOnBoxd")}
							</Button>
						</Stack>
						<ErrorLine text={deleting.error} />
					</Stack>
				)}
			</Stack>
			<MachineSettingsExtras machine={thing} readOnly={readOnly} workspace={workspace} />
		</>
	);
}
