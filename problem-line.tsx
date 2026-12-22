// A thing's last problem on the page: its plain words in a notice, and boxd's own words behind Details.

import { CodeSnippet, Collapsible, Notice, Stack } from "@earendil-works/elanor-react";
import type { Problem } from "@earendil-works/pi-roam/v1";
import { useMessages, useMessageText } from "@earendil-works/pi-roam/v1/web";
import { messages } from "./messages.ts";

/** The notice for `problem`, nothing when there is none. */
export function ProblemLine({ problem }: { readonly problem: Problem | null }) {
	const { t } = useMessages(messages);
	const text = useMessageText();
	if (problem === null) return null;
	return (
		<Notice.Root data-boxd-problem={problem.message.key} defaultOpen live={false} semantic="negative">
			<Notice.Icon />
			<Notice.Title>{text(problem.message)}</Notice.Title>
			{problem.details === "" ? null : (
				<Notice.Detail>
					<Collapsible.Root>
						<Collapsible.Trigger data-boxd-details-toggle>{t("details")}</Collapsible.Trigger>
						<Collapsible.Panel>
							<Stack align="start" gap="xxSmall">
								<CodeSnippet data-boxd-details>{problem.details}</CodeSnippet>
							</Stack>
						</Collapsible.Panel>
					</Collapsible.Root>
				</Notice.Detail>
			)}
		</Notice.Root>
	);
}
