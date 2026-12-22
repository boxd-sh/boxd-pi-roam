// The boxd connection's make form: the API key, the org and the region, and Test connection. The key reaches the
// server only as the draft stages it (a one-time handle); the make's input carries the handle. Make is held until a
// test of exactly these fields passed.

import { Button, Field, Input, Stack } from "@earendil-works/elanor-react";
import {
	ErrorLine,
	type MakeProps,
	type MakeState,
	useAction,
	useHeld,
	useMakeState,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useRef, useState } from "react";
import { type AccountInput, BoxdDraft, type TestResult } from "./contract.ts";
import { messages } from "./messages.ts";
import { TestSteps } from "./test-steps.tsx";

/** No state of the draft is read: its methods only. */
const NOTHING = [] as const;

/** The form: see the file's head. */
export function AccountMake({ workspace, onState, blocked }: MakeProps<AccountInput>) {
	const { t } = useMessages(messages);
	const drafting = useHeld(BoxdDraft, { workspace, account: "" }, NOTHING);
	const draft = drafting.kind === "ready" ? drafting.held : undefined;
	const testing = useAction(draft);
	const [key, setKey] = useState("");
	const [org, setOrg] = useState("");
	const [region, setRegion] = useState("");
	// The test of the fields as they are now: a change drops it.
	const [tested, setTested] = useState<{ readonly result: TestResult; readonly input: AccountInput } | undefined>();
	const newest = useRef(0);
	const changed = () => {
		newest.current++;
		setTested(undefined);
	};
	const test = () =>
		testing.run(async (ctx) => {
			if (draft === undefined) return;
			const ticket = ++newest.current;
			const handle = await draft.plain.stageKey({ key: key.trim() }, ctx);
			const result = await draft.plain.test({ key: handle, org: org.trim(), region: region.trim() }, ctx);
			if (ticket !== newest.current) return;
			setTested({ result, input: { key: handle, org: org.trim(), region: region.trim() } });
		});
	const name = org.trim() === "" ? "boxd" : `boxd ${org.trim()}`;
	useMakeState(onState, (): MakeState<AccountInput> => {
		switch (drafting.kind) {
			case "loading":
				return { kind: "waiting", name };
			case "unavailable":
				return { kind: "missing", line: drafting.why ?? t("noMake"), name };
			case "failed":
				return { kind: "missing", line: drafting.error, name };
			case "ready":
				if (tested?.result.ok === true) return { kind: "ready", input: tested.input, name };
				return testing.pending ? { kind: "waiting", name } : { kind: "missing", line: t("testFirst"), name };
		}
	}, [drafting, tested, testing.pending, t, name]);
	const frozen = blocked || testing.pending;
	return (
		<Stack data-boxd-account-make gap="medium">
			<Field.Root>
				<Field.Label>{t("apiKey")}</Field.Label>
				<Input
					autoComplete="off"
					data-boxd-key
					disabled={frozen}
					onValueChange={(next: string) => {
						setKey(next);
						changed();
					}}
					type="password"
					value={key}
				/>
				<Field.Description>{t("apiKeyHint")}</Field.Description>
			</Field.Root>
			<PlaceFields
				disabled={frozen}
				onChange={(next) => {
					setOrg(next.org);
					setRegion(next.region);
					changed();
				}}
				org={org}
				region={region}
			/>
			<Stack direction="row" gap="small">
				<Button data-boxd-test-run disabled={frozen || draft === undefined || key.trim().length < 8} onClick={test}>
					{testing.pending ? t("testing") : t("test")}
				</Button>
			</Stack>
			<ErrorLine text={testing.error} />
			{tested === undefined ? null : <TestSteps result={tested.result} />}
		</Stack>
	);
}

/** The org and region fields. */
export function PlaceFields({
	org,
	region,
	onChange,
	disabled,
}: {
	readonly org: string;
	readonly region: string;
	readonly onChange: (next: { org: string; region: string }) => void;
	readonly disabled?: boolean;
}) {
	const { t } = useMessages(messages);
	return (
		<>
			<Field.Root>
				<Field.Label>{t("org")}</Field.Label>
				<Input
					autoComplete="off"
					data-boxd-org
					disabled={disabled}
					onValueChange={(next: string) => onChange({ org: next, region })}
					value={org}
				/>
				<Field.Description>{t("orgHint")}</Field.Description>
			</Field.Root>
			<Field.Root>
				<Field.Label>{t("region")}</Field.Label>
				<Input
					autoComplete="off"
					data-boxd-region
					disabled={disabled}
					onValueChange={(next: string) => onChange({ org, region: next })}
					value={region}
				/>
				<Field.Description>{t("regionHint")}</Field.Description>
			</Field.Root>
		</>
	);
}
