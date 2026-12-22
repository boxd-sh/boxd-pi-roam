// The agents' how-to for previews on boxd machines: one constant text that sends them to the preview (not an HTML
// widget), opens it private, and passes `public: true` only when the person asked for a public link.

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
		assert.match(PREVIEW_TEXT, /Start the app on 127\.0\.0\.1/);
		assert.match(PREVIEW_TEXT, /await tools\.pi__ports__forwards__open\(\{ port, name \}\)/);
		assert.match(PREVIEW_TEXT, /codemode script/);
		assert.match(PREVIEW_TEXT, /private to the person/);
		assert.match(PREVIEW_TEXT, /public: true only when the person asked/);
		assert.match(PREVIEW_TEXT, /public link reaches the app on 0\.0\.0\.0 only/);
		assert.match(PREVIEW_TEXT, /allowedHosts: \[".boxd.sh"\]/);
		assert.match(PREVIEW_TEXT, /plain short sentence/);
	});
});
