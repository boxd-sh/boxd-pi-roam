// The boxd connection's Settings part, for Edit: when the key was saved (never the key), Replace key, the org and
// region with Save, Test connection, and the last problem. Shown from above it is read only.

import { Button, Field, Input, Stack, Text } from "@earendil-works/elanor-react";
import {
	ErrorLine,
	RowHeading,
	type ThingSettingsProps,
	useAction,
	useHeld,
	useMessages,
	useWatch,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { AgentsSection, SnapshotsSection } from "./account-copies.tsx";
import { PlaceFields } from "./account-make.tsx";
import { type BoxdAccount, BoxdDraft, type TestResult } from "./contract.ts";
import { messages } from "./messages.ts";
import { ProblemLine } from "./problem-line.tsx";
import { TestSteps } from "./test-steps.tsx";

const NOTHING = [] as const;

/** The Settings part: see the file's head. */
export function AccountSettings({ workspace, thing, readOnly, held }: ThingSettingsProps<typeof BoxdAccount>) {
	const { t } = useMessages(messages);
	const edit = held.can.edit;
	const org = useWatch(edit?.org);
	const region = useWatch(edit?.region);
	const savedAt = useWatch(edit?.keySavedAt);
	const problem = useWatch(edit?.problem);
	const drafting = useHeld(BoxdDraft, { workspace, account: readOnly ? "" : thing }, NOTHING);
	const draft = drafting.kind === "ready" && !readOnly ? drafting.held : undefined;
	const saving = useAction(edit);
	const testing = useAction(edit);
	const keying = useAction(edit);
	const [place, setPlace] = useState<{ org: string; region: string } | undefined>();
	const [key, setKey] = useState("");
	const [result, setResult] = useState<TestResult | undefined>();
	if (edit === undefined || org === undefined || region === undefined) return null;
	const shown = place ?? { org, region };
	const changed = shown.org.trim() !== org || shown.region.trim() !== region;
	const busy = saving.pending || testing.pending || keying.pending;
	return (
		<Stack data-boxd-account-settings gap="medium">
			<RowHeading>{t("apiKey")}</RowHeading>
			<Text data-boxd-key-saved>
				{t("keySaved", savedAt === undefined ? "" : new Date(savedAt).toLocaleString())}
			</Text>
			{readOnly ? null : (
				<Stack gap="small">
					<Field.Root>
						<Field.Label>{t("replaceKey")}</Field.Label>
						<Input
							autoComplete="off"
							data-boxd-new-key
							disabled={busy}
							onValueChange={(next: string) => setKey(next)}
							type="password"
							value={key}
						/>
					</Field.Root>
					<Stack direction="row">
						<Button
							data-boxd-replace-key
							disabled={busy || draft === undefined || key.trim().length < 8}
							hierarchy="secondary"
							onClick={() =>
								keying.run(async (ctx) => {
									if (draft === undefined) return;
									const handle = await draft.plain.stageKey({ key: key.trim() }, ctx);
									await edit.setKey({ key: handle }, ctx);
									setKey("");
								})
							}
						>
							{t("replaceKey")}
						</Button>
					</Stack>
					<ErrorLine text={keying.error} />
				</Stack>
			)}
			<RowHeading>{t("connection")}</RowHeading>
			{readOnly ? (
				<Text>
					{t("org")}: {org || "-"} · {t("region")}: {region || "-"}
				</Text>
			) : (
				<Stack gap="small">
					<PlaceFields disabled={busy} onChange={(next) => setPlace(next)} org={shown.org} region={shown.region} />
					<Stack direction="row" gap="small">
						<Button
							data-boxd-save-place
							disabled={busy || !changed}
							onClick={() =>
								saving.run(async (ctx) => {
									await edit.setPlace({ org: shown.org.trim(), region: shown.region.trim() }, ctx);
									setPlace(undefined);
								})
							}
						>
							{saving.pending ? t("saving") : t("save")}
						</Button>
						<Button
							data-boxd-test-run
							disabled={busy || changed}
							hierarchy="secondary"
							onClick={() => testing.run(async (ctx) => setResult(await edit.test(ctx)))}
						>
							{testing.pending ? t("testing") : t("test")}
						</Button>
					</Stack>
					<ErrorLine text={saving.error ?? testing.error} />
				</Stack>
			)}
			{result === undefined ? null : <TestSteps result={result} />}
			<ProblemLine problem={problem ?? null} />
			<AgentsSection edit={edit} readOnly={readOnly} />
			{readOnly ? null : <SnapshotsSection edit={edit} remove={held.can.removeSnapshot} />}
			<Text color="secondary" data-boxd-remove-account>
				{t("removeAccountKeeps")}
			</Text>
		</Stack>
	);
}
