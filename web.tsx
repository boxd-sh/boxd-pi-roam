// The plugin's web facet: the two kinds' looks, their Make steps and Settings parts, and the plugin's texts. Both are
// configuration: they shape the place they are in (Settings, New).

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { CloudIcon, ComputerIcon, plugin, type RouteShape, thingPage } from "@earendil-works/pi-roam/v1/web";
import { SessionParts, sidePart } from "@earendil-works/pi-roam/v1/web/transcript";
import { AccountMake } from "./account-make.tsx";
import { AccountSettings } from "./account-settings.tsx";
import { BoxdMark } from "./boxd-mark.tsx";
import { BoxdAccount, BoxdMachine } from "./contract.ts";
import { MachineMake } from "./machine-make.tsx";
import { MachineSettings } from "./machine-settings.tsx";
import { messages } from "./messages.ts";
import { PreviewOpener, PreviewPanel, PreviewTabName } from "./preview-panel.tsx";

/** The Preview panel's token: a view of a session, from its "+" menu. */
export const PreviewPane = plugin("boxd.machines").sidePart<undefined>("preview");

/** The panel's tab icon: boxd's mark, a little smaller than Pi's outline icons beside it, so it weighs the same. */
function SmallMark() {
	return <BoxdMark size={14} />;
}

/** The panel's piece of the address: none (it shows the conversation's machine). */
const NO_SEGMENTS: RouteShape<undefined> = {
	parse: (segments) => (segments.length === 0 ? { value: undefined, inner: [] } : undefined),
	format: () => [],
};

export default defineFacet((_host, self) => {
	thingPage(self, BoxdAccount, {
		title: messages.message("account"),
		icon: CloudIcon,
		views: [],
		configuration: true,
		make: { component: AccountMake },
		settings: { component: AccountSettings },
	});
	thingPage(self, BoxdMachine, {
		title: messages.message("machine"),
		icon: ComputerIcon,
		views: [],
		configuration: true,
		make: { component: MachineMake },
		settings: { component: MachineSettings },
	});
	self.contribute(SessionParts, [
		sidePart({
			token: PreviewPane,
			title: messages.message("preview"),
			icon: SmallMark,
			component: PreviewPanel,
			route: NO_SEGMENTS,
			tabName: PreviewTabName,
			commands: PreviewOpener,
		}),
	]);
	self.contribute(Translations, messages.translations);
});
