// Test connection's result as a list: each step, passed or failed, in plain words, with boxd's own words below a
// failed one.

import { Stack, Text } from "@earendil-works/elanor-react";
import { useMessages, useMessageText } from "@earendil-works/pi-roam/v1/web";
import type { TestResult } from "./contract.ts";
import { messages } from "./messages.ts";

/** The steps of one test. */
export function TestSteps({ result }: { readonly result: TestResult }) {
	const { t } = useMessages(messages);
	const text = useMessageText();
	const label = { key: t("stepKey"), org: t("stepOrg"), machines: t("stepMachines") };
	return (
		<Stack data-boxd-test={result.ok ? "passed" : "failed"} gap="xSmall">
			{result.steps.map((step) => (
				<Stack data-boxd-step={step.step} data-boxd-step-ok={String(step.ok)} gap="xxSmall" key={step.step}>
					<Text>
						{step.ok ? "✓" : "✗"} {label[step.step]}: {text(step.message)}
					</Text>
					{step.details === "" ? null : <Text color="secondary">{step.details}</Text>}
				</Stack>
			))}
		</Stack>
	);
}
