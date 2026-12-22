// Every list item the page drew sits in a list: a kit row (`SwitchRow`, `ValueRow`, ...) is an `li` and belongs in a
// `RowList`; outside one the browser draws a stray bullet beside it.

import assert from "node:assert/strict";

/** Fails when an `li` in the document is not a child of a `ul` or `ol`. */
export function assertListItemsInLists(): void {
	const stray = [...document.querySelectorAll("li")].filter(
		(item) => item.parentElement?.tagName !== "UL" && item.parentElement?.tagName !== "OL",
	);
	assert.deepEqual(
		stray.map((item) => item.textContent?.slice(0, 60)),
		[],
		"list items outside a list (a kit row needs a RowList)",
	);
}
