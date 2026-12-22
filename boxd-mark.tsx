// boxd's mark: the notched square of its logo, one colour (the text's: it follows the theme), 16 px by default.

/** boxd's mark, decorative (its label is the control's or the heading's beside it). */
export function BoxdMark({ size = 16 }: { readonly size?: number }) {
	return (
		<svg aria-hidden="true" fill="currentColor" focusable="false" height={size} viewBox="0 0 24 24" width={size}>
			<path d="M 2 0 L 22 0 A 2 2 0 0 1 24 2 L 24 22 A 2 2 0 0 1 22 24 L 6.8 24 A 2 2 0 0 1 4.8 22 L 4.8 21.2 A 2 2 0 0 0 2.8 19.2 L 2 19.2 A 2 2 0 0 1 0 17.2 L 0 2 A 2 2 0 0 1 2 0 Z" />
		</svg>
	);
}
