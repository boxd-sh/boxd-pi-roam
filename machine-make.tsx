// The boxd machine's make form: a boxd connection, then an existing machine at boxd (listed through the person's
// draft of that connection) or the settings of a new one (size, idle hibernation, an optional delete-after). A new
// machine is created at boxd once the thing is made: its Settings show it being created.

import { Button, Field, Input, Radio, SelectionControlAndLabel, Stack, Text } from "@earendil-works/elanor-react";
import { compareNames } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	type MakeProps,
	type MakeState,
	useAction,
	useHeld,
	useMakeState,
	useMessages,
	useThings,
} from "@earendil-works/pi-roam/v1/web";
import { useMemo, useState } from "react";
import { snapshotLine } from "./account-copies.tsx";
import {
	BoxdAccount,
	type BoxdAccountId,
	BoxdDraft,
	type ListedSnapshot,
	type MachineInput,
	type MachineSize,
} from "./contract.ts";
import { messages } from "./messages.ts";

const NOTHING = [] as const;
const SIZES: readonly MachineSize[] = ["1x4", "2x8", "4x16", "8x32"];
type Listed = { readonly id: string; readonly name: string; readonly status: string; readonly isolated: boolean };

/** The form: see the file's head. */
export function MachineMake({ workspace, onState, blocked }: MakeProps<MachineInput>) {
	const { t } = useMessages(messages);
	const accounts = useThings(workspace, { kind: BoxdAccount });
	const rows = useMemo(() => (accounts.kind === "ready" ? [...accounts.rows].sort(compareNames) : []), [accounts]);
	const [chosen, setChosen] = useState<BoxdAccountId | undefined>();
	const account = chosen ?? (rows.length === 1 ? (rows[0]!.thing as BoxdAccountId) : undefined);
	const [mode, setMode] = useState<"attach" | "create" | "snapshot">("create");
	const [snapshots, setSnapshots] = useState<readonly ListedSnapshot[] | undefined>();
	const [snapshot, setSnapshot] = useState<string | undefined>();
	const [size, setSize] = useState<MachineSize>("2x8");
	const [hibernate, setHibernate] = useState("30");
	const [deleteAfter, setDeleteAfter] = useState("");
	const [picked, setPicked] = useState<Listed | undefined>();
	const [listed, setListed] = useState<readonly Listed[] | undefined>();
	const drafting = useHeld(BoxdDraft, { workspace, account: account ?? "" }, NOTHING);
	const draft = drafting.kind === "ready" && account !== undefined ? drafting.held : undefined;
	const loading = useAction(draft);
	const hibernateMinutes = wholeNumber(hibernate, 0, 10_080);
	const deleteHours = deleteAfter.trim() === "" ? undefined : wholeNumber(deleteAfter, 1, 8_760);
	const input = useMemo((): MachineInput | undefined => {
		if (account === undefined) return undefined;
		if (mode === "attach") return picked === undefined ? undefined : { kind: "attach", account, machine: picked.id };
		if (hibernateMinutes === null || deleteHours === null) return undefined;
		if (mode === "snapshot")
			return snapshot === undefined
				? undefined
				: {
						kind: "snapshot",
						account,
						snapshot,
						hibernateAfterMinutes: hibernateMinutes,
						...(deleteHours === undefined ? {} : { deleteAfterHours: deleteHours }),
					};
		return {
			kind: "create",
			account,
			settings: {
				size,
				hibernateAfterMinutes: hibernateMinutes,
				...(deleteHours === undefined ? {} : { deleteAfterHours: deleteHours }),
			},
		};
	}, [account, mode, picked, snapshot, size, hibernateMinutes, deleteHours]);
	const name = mode === "attach" ? (picked?.name ?? "") : t("machine");
	useMakeState(onState, (): MakeState<MachineInput> => {
		if (accounts.kind === "loading") return { kind: "waiting", name };
		if (rows.length === 0) return { kind: "missing", line: t("noConnections"), name };
		if (input === undefined)
			return {
				kind: "missing",
				line:
					account === undefined
						? t("chooseConnection")
						: mode === "snapshot"
							? t("pickSnapshot")
							: t("pickMachine"),
				name,
			};
		return { kind: "ready", input, name };
	}, [accounts.kind, rows.length, input, account, t, name, mode]);
	return (
		<Stack data-boxd-machine-make gap="medium">
			{rows.length === 0 ? (
				<Text data-boxd-no-connections>{accounts.kind === "loading" ? "" : t("noConnections")}</Text>
			) : (
				<Radio.Group
					aria-label={t("connection")}
					data-boxd-accounts
					disabled={blocked}
					onValueChange={(next: string) => {
						setChosen(next as BoxdAccountId);
						setPicked(undefined);
						setListed(undefined);
						setSnapshot(undefined);
						setSnapshots(undefined);
					}}
					value={account ?? ""}
				>
					<Text>{t("connection")}</Text>
					<Stack gap="xxSmall">
						{rows.map((row) => (
							<SelectionControlAndLabel
								control={
									<Radio.Root data-boxd-account={row.thing} value={row.thing}>
										<Radio.Indicator />
									</Radio.Root>
								}
								key={row.thing}
							>
								{row.name}
							</SelectionControlAndLabel>
						))}
					</Stack>
				</Radio.Group>
			)}
			<Radio.Group
				aria-label={t("attachOrCreate")}
				data-boxd-mode
				disabled={blocked}
				onValueChange={(next: string) =>
					setMode(next === "attach" ? "attach" : next === "snapshot" ? "snapshot" : "create")
				}
				value={mode}
			>
				<Text>{t("attachOrCreate")}</Text>
				<Stack gap="xxSmall">
					{(["create", "attach", "snapshot"] as const).map((one) => (
						<SelectionControlAndLabel
							control={
								<Radio.Root data-boxd-mode-option={one} value={one}>
									<Radio.Indicator />
								</Radio.Root>
							}
							key={one}
						>
							{one === "snapshot" ? t("fromSnapshot") : t(one)}
						</SelectionControlAndLabel>
					))}
				</Stack>
			</Radio.Group>
			{mode === "snapshot" ? (
				<Stack data-boxd-from-snapshot gap="small">
					<Stack direction="row">
						<Button
							data-boxd-load-snapshots
							disabled={blocked || draft === undefined || loading.pending}
							hierarchy="secondary"
							onClick={() =>
								loading.run(async (ctx) => setSnapshots(draft ? await draft.plain.snapshots(ctx) : []))
							}
						>
							{t("loadSnapshots")}
						</Button>
					</Stack>
					<ErrorLine text={loading.error} />
					{snapshots === undefined ? null : snapshots.length === 0 ? (
						<Text>{t("noSnapshots")}</Text>
					) : (
						<Radio.Group
							aria-label={t("pickSnapshot")}
							data-boxd-snapshots-pick
							disabled={blocked}
							onValueChange={(next: string) => setSnapshot(next)}
							value={snapshot ?? ""}
						>
							<Stack gap="xxSmall">
								{snapshots.map((one) => (
									<SelectionControlAndLabel
										control={
											<Radio.Root data-boxd-pick-snapshot={one.name} value={one.name}>
												<Radio.Indicator />
											</Radio.Root>
										}
										key={one.name}
									>
										{one.name} · {snapshotLine(one, t)}
										{one.storage === "local" ? "" : ` · ${t("snapshotArchived")}`}
									</SelectionControlAndLabel>
								))}
							</Stack>
						</Radio.Group>
					)}
					<Field.Root invalid={hibernateMinutes === null}>
						<Field.Label>{t("hibernateAfter")}</Field.Label>
						<Input
							data-boxd-hibernate
							disabled={blocked}
							inputMode="numeric"
							onValueChange={(next: string) => setHibernate(next)}
							value={hibernate}
						/>
						<Field.Description>{t("hibernateAfterHint")}</Field.Description>
					</Field.Root>
					<Field.Root invalid={deleteHours === null}>
						<Field.Label>{t("deleteAfter")}</Field.Label>
						<Input
							data-boxd-delete-after
							disabled={blocked}
							inputMode="numeric"
							onValueChange={(next: string) => setDeleteAfter(next)}
							value={deleteAfter}
						/>
						<Field.Description>{t("deleteAfterHint")}</Field.Description>
					</Field.Root>
					<Text color="secondary">{t("snapshotHolds")}</Text>
					<Text color="secondary">{t("snapshotSlow")}</Text>
				</Stack>
			) : mode === "create" ? (
				<Stack gap="small">
					<Radio.Group
						aria-label={t("size")}
						data-boxd-sizes
						disabled={blocked}
						onValueChange={(next: string) => setSize(next as MachineSize)}
						value={size}
					>
						<Text>{t("size")}</Text>
						<Stack gap="xxSmall">
							{SIZES.map((one) => (
								<SelectionControlAndLabel
									control={
										<Radio.Root data-boxd-size={one} value={one}>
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
					<Field.Root invalid={hibernateMinutes === null}>
						<Field.Label>{t("hibernateAfter")}</Field.Label>
						<Input
							data-boxd-hibernate
							disabled={blocked}
							inputMode="numeric"
							onValueChange={(next: string) => setHibernate(next)}
							value={hibernate}
						/>
						<Field.Description>{t("hibernateAfterHint")}</Field.Description>
					</Field.Root>
					<Field.Root invalid={deleteHours === null}>
						<Field.Label>{t("deleteAfter")}</Field.Label>
						<Input
							data-boxd-delete-after
							disabled={blocked}
							inputMode="numeric"
							onValueChange={(next: string) => setDeleteAfter(next)}
							value={deleteAfter}
						/>
						<Field.Description>{t("deleteAfterHint")}</Field.Description>
					</Field.Root>
					<Text color="secondary">{t("createdNote")}</Text>
				</Stack>
			) : (
				<Stack gap="small">
					<Stack direction="row">
						<Button
							data-boxd-load-machines
							disabled={blocked || draft === undefined || loading.pending}
							hierarchy="secondary"
							onClick={() => loading.run(async (ctx) => setListed(draft ? await draft.plain.machines(ctx) : []))}
						>
							{t("loadMachines")}
						</Button>
					</Stack>
					<ErrorLine text={loading.error} />
					{listed === undefined ? null : listed.length === 0 ? (
						<Text>{t("noMachines")}</Text>
					) : (
						<Radio.Group
							aria-label={t("pickMachine")}
							data-boxd-machines
							disabled={blocked}
							onValueChange={(next: string) => setPicked(listed.find((m) => m.id === next))}
							value={picked?.id ?? ""}
						>
							<Stack gap="xxSmall">
								{listed.map((m) => (
									<SelectionControlAndLabel
										control={
											<Radio.Root data-boxd-pick={m.name} value={m.id}>
												<Radio.Indicator />
											</Radio.Root>
										}
										key={m.id}
									>
										{m.name} ({m.status}){m.isolated ? "" : ` · ${t("notIsolatedHint")}`}
									</SelectionControlAndLabel>
								))}
							</Stack>
						</Radio.Group>
					)}
				</Stack>
			)}
		</Stack>
	);
}

/** A whole number from `min` to `max` typed in `text`; `null` when it is none. */
function wholeNumber(text: string, min: number, max: number): number | null {
	const n = Number(text.trim());
	return text.trim() !== "" && Number.isInteger(n) && n >= min && n <= max ? n : null;
}
