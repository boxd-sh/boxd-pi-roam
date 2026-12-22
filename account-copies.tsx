// The boxd connection's Settings parts for copies and agents, for Edit: whether agents can create machines with it and
// within what (switched off by default), with how many of theirs exist now; and the org's snapshots, each with its size
// and date, where a person with Delete snapshots deletes one this Pi saved after typing its name.

import { Button, Field, Input, Radio, SelectionControlAndLabel, Stack, Text } from "@earendil-works/elanor-react";
import {
	ErrorLine,
	RowHeading,
	RowList,
	SwitchRow,
	type ThingSettingsProps,
	useAction,
	useMessages,
	useWatch,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import type { AgentLimits, BoxdAccount, ListedSnapshot, MachineSize } from "./contract.ts";
import { messages } from "./messages.ts";

const SIZES: readonly MachineSize[] = ["1x4", "2x8", "4x16", "8x32"];

type Can = ThingSettingsProps<typeof BoxdAccount>["held"]["can"];
type Edit = NonNullable<Can["edit"]>;
type Remove = Can["removeSnapshot"];

/** Whether agents can create machines, and within what: see the file's head. */
export function AgentsSection({ edit, readOnly }: { readonly edit: Edit; readonly readOnly: boolean }) {
	const { t } = useMessages(messages);
	const limits = useWatch(edit.agents);
	const saving = useAction(edit);
	const counting = useAction(edit);
	const [draft, setDraft] = useState<
		{ max: string; size: MachineSize; hours: string; snapshots: string } | undefined
	>();
	const [count, setCount] = useState<number | undefined>();
	if (limits === undefined) return null;
	const shown = draft ?? {
		max: String(limits.max),
		size: limits.size,
		hours: limits.deleteAfterHours === null ? "" : String(limits.deleteAfterHours),
		snapshots: String(limits.maxSnapshots),
	};
	const max = whole(shown.max, 1, 50);
	const hours = shown.hours.trim() === "" ? null : whole(shown.hours, 1, 8_760);
	const snapshots = whole(shown.snapshots, 0, 50);
	const valid = max !== undefined && hours !== undefined && snapshots !== undefined;
	const save = (next: AgentLimits) =>
		saving.run(async (ctx) => {
			await edit.setAgents(next, ctx);
			setDraft(undefined);
		});
	return (
		<Stack data-boxd-agents gap="small">
			<RowHeading>{t("agentsHeading")}</RowHeading>
			<RowList>
				<SwitchRow
					checked={limits.on}
					data={{ "data-boxd-agents-on": String(limits.on) }}
					description={t("agentsHint")}
					disabled={readOnly || saving.pending}
					label={t("agentsTitle")}
					{...(readOnly
						? {}
						: {
								// The switch alone: unsaved edits of the limits wait for Save.
								onChange: (on: boolean) => saving.run((ctx) => edit.setAgents({ ...limits, on }, ctx)),
							})}
				/>
			</RowList>
			{readOnly ? null : (
				<Stack gap="small">
					<Field.Root invalid={max === undefined}>
						<Field.Label>{t("agentsMax")}</Field.Label>
						<Input
							data-boxd-agents-max
							disabled={saving.pending}
							inputMode="numeric"
							onValueChange={(next: string) => setDraft({ ...shown, max: next })}
							value={shown.max}
						/>
					</Field.Root>
					<Radio.Group
						aria-label={t("agentsSize")}
						data-boxd-agents-size
						disabled={saving.pending}
						onValueChange={(next: string) => setDraft({ ...shown, size: next as MachineSize })}
						value={shown.size}
					>
						<Text>{t("agentsSize")}</Text>
						<Stack gap="xxSmall">
							{SIZES.map((one) => (
								<SelectionControlAndLabel
									control={
										<Radio.Root data-boxd-agents-size-option={one} value={one}>
											<Radio.Indicator />
										</Radio.Root>
									}
									key={one}
								>
									{t(`size${one}`)}
								</SelectionControlAndLabel>
							))}
						</Stack>
					</Radio.Group>
					<Field.Root invalid={hours === undefined}>
						<Field.Label>{t("agentsDeleteAfter")}</Field.Label>
						<Input
							data-boxd-agents-hours
							disabled={saving.pending}
							inputMode="numeric"
							onValueChange={(next: string) => setDraft({ ...shown, hours: next })}
							value={shown.hours}
						/>
						<Field.Description>{t("agentsDeleteAfterHint")}</Field.Description>
					</Field.Root>
					<Field.Root invalid={snapshots === undefined}>
						<Field.Label>{t("agentsMaxSnapshots")}</Field.Label>
						<Input
							data-boxd-agents-snapshots
							disabled={saving.pending}
							inputMode="numeric"
							onValueChange={(next: string) => setDraft({ ...shown, snapshots: next })}
							value={shown.snapshots}
						/>
					</Field.Root>
					<Stack direction="row" gap="small">
						<Button
							data-boxd-agents-save
							disabled={saving.pending || draft === undefined || !valid}
							onClick={() =>
								save({
									on: limits.on,
									max: max ?? limits.max,
									size: shown.size,
									deleteAfterHours: hours ?? null,
									maxSnapshots: snapshots ?? limits.maxSnapshots,
								})
							}
						>
							{saving.pending ? t("saving") : t("save")}
						</Button>
						<Button
							data-boxd-agents-count
							disabled={counting.pending}
							hierarchy="secondary"
							onClick={() => counting.run(async (ctx) => setCount((await edit.agentMachines(ctx)).length))}
						>
							{t("agentsCount")}
						</Button>
					</Stack>
					{count === undefined ? null : (
						<Text data-boxd-agents-made>{t("agentsMade", String(count), String(limits.max))}</Text>
					)}
					<ErrorLine text={saving.error ?? counting.error} />
				</Stack>
			)}
		</Stack>
	);
}

/** The org's snapshots: see the file's head. */
export function SnapshotsSection({ edit, remove }: { readonly edit: Edit; readonly remove: Remove }) {
	const { t } = useMessages(messages);
	const loading = useAction(edit);
	const deleting = useAction(remove);
	const [listed, setListed] = useState<readonly ListedSnapshot[] | undefined>();
	const [typing, setTyping] = useState<{ name: string; typed: string } | undefined>();
	const load = () => loading.run(async (ctx) => setListed(await edit.snapshots(ctx)));
	return (
		<Stack data-boxd-snapshots gap="small">
			<RowHeading>{t("snapshots")}</RowHeading>
			<Text color="secondary">{t("snapshotsHint")}</Text>
			<Stack direction="row">
				<Button data-boxd-load-snapshots disabled={loading.pending} hierarchy="secondary" onClick={load}>
					{t("loadSnapshots")}
				</Button>
			</Stack>
			<ErrorLine text={loading.error} />
			{listed === undefined ? null : listed.length === 0 ? (
				<Text>{t("noSnapshots")}</Text>
			) : (
				<Stack gap="xSmall">
					{listed.map((one) => (
						<Stack data-boxd-snapshot={one.name} gap="xxSmall" key={one.name}>
							<Text>
								{one.name} · {snapshotLine(one, t)}
								{one.mine ? ` · ${t("snapshotMine")}` : ""}
							</Text>
							{one.mine && remove !== undefined ? (
								typing?.name === one.name ? (
									<Stack gap="xxSmall">
										<Field.Root>
											<Field.Label>{t("deleteSnapshotHint", one.name)}</Field.Label>
											<Input
												autoComplete="off"
												data-boxd-snapshot-delete-name
												disabled={deleting.pending}
												onValueChange={(next: string) => setTyping({ name: one.name, typed: next })}
												value={typing.typed}
											/>
										</Field.Root>
										<Stack direction="row">
											<Button
												data-boxd-snapshot-delete-run
												disabled={deleting.pending || typing.typed.trim() !== one.name}
												hierarchy="secondary"
												semantic="negative"
												onClick={() =>
													deleting.run(async (ctx) => {
														await remove.deleteSnapshot({ name: one.name }, ctx);
														setTyping(undefined);
														setListed(await edit.snapshots(ctx));
													})
												}
											>
												{deleting.pending ? t("deleting") : t("deleteSnapshot")}
											</Button>
										</Stack>
									</Stack>
								) : (
									<Stack direction="row">
										<Button
											data-boxd-snapshot-delete
											hierarchy="secondary"
											onClick={() => setTyping({ name: one.name, typed: "" })}
										>
											{t("deleteSnapshot")}
										</Button>
									</Stack>
								)
							) : null}
						</Stack>
					))}
				</Stack>
			)}
			<ErrorLine text={deleting.error} />
		</Stack>
	);
}

/** A snapshot's size and date, as one muted line's words. */
export function snapshotLine(
	one: { readonly sizeBytes: number; readonly createdAt: number },
	t: (key: "snapshotLine", size: string, when: string) => string,
): string {
	const gb = one.sizeBytes / 1e9;
	const size = gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.max(1, Math.round(one.sizeBytes / 1e6))} MB`;
	return t("snapshotLine", size, one.createdAt === 0 ? "-" : new Date(one.createdAt).toLocaleString());
}

/** A whole number from `min` to `max` in `text`, else `undefined`. */
function whole(text: string, min: number, max: number): number | undefined {
	const n = Number(text.trim());
	return text.trim() !== "" && Number.isInteger(n) && n >= min && n <= max ? n : undefined;
}
