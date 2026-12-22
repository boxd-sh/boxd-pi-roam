// The agents' how-to for previews on boxd machines: one constant text that sends them to the preview (not an HTML
// widget), binds the app where the address reaches it, and opens it with `public: true` the first time.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { PREVIEW_SECTION, PREVIEW_TEXT } from "../worker.ts";

describe("the preview section", () => {
	it("says how to open a preview right the first time, and never changes", async () => {
		const once = await PREVIEW_SECTION.render({} as never, context);
		assert.equal(once, PREVIEW_TEXT);
		assert.equal(await PREVIEW_SECTION.render({} as never, context), once, "the same text every request");
		assert.match(PREVIEW_TEXT, /not an HTML\s+widget/);
		assert.match(PREVIEW_TEXT, /0\.0\.0\.0/);
		assert.match(PREVIEW_TEXT, /allowedHosts: \[".boxd.sh"\]/);
		assert.match(PREVIEW_TEXT, /await tools\.pi__ports__forwards__open\(\{ port, name, public: true \}\)/);
		assert.match(PREVIEW_TEXT, /codemode script/);
		assert.match(PREVIEW_TEXT, /anyone with the link can open the app/);
		assert.match(PREVIEW_TEXT, /plain short sentence/);
	});
});
