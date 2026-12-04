/**
 * The Git panel's guide artwork.
 *
 * The right column's guide draws every entry as a 36×36 fixed-palette glyph —
 * the workspace files folder, the terminal prompt, the browser globe — so an
 * entry that arrived with a monochrome icon would read as a different kind of
 * thing standing in the same list. This follows the same contract the platform's
 * own artwork does (`guide-artwork.tsx`, `plugin-artwork.tsx`): one colour of its
 * own rather than `currentColor`, a 36×36 viewBox, `{ size, className }`, and
 * `aria-hidden` — the guide is decorative, and nothing about it should follow
 * the surrounding ink.
 *
 * The weight is the family's too: the siblings are drawn with ~3.5px strokes and
 * solid fills, so a hairline glyph would look like it was left at draft size.
 * The shape is the commit graph every git surface uses — two commits on a line,
 * a third on a branch curving away — drawn with filled nodes so the shape still
 * reads at the 22–26px the guide actually renders it. Sizes were checked at all
 * three against the folder, prompt, and globe.
 */

import type { IconProps } from '@deepseek-ai/dsh-client-ui-primitives'

/** The one colour the glyph is drawn in, as each sibling has one. */
const BRANCH = '#7C5CFF'

/**
 * Render the Git panel's guide artwork.
 * @param props - canvas size and layout class supplied by the guide.
 * @returns an ornamental SVG hidden from assistive technology.
 */
export function GitArtworkBranch({ size = 36, className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      className={className}
      aria-hidden="true"
      viewBox="0 0 36 36"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      {/* The trunk: two commits on one line. */}
      <path d="M12.5 12.5V25" stroke={BRANCH} strokeWidth="3.6" strokeLinecap="round" />
      {/* The branch: a third commit curving away from the line. */}
      <path d="M12.5 19C12.5 14.8 16.6 12.5 21 12.5" stroke={BRANCH} strokeWidth="3.6" strokeLinecap="round" />
      <circle cx="12.5" cy="9.5" r="4.3" fill={BRANCH} />
      <circle cx="12.5" cy="27" r="4.3" fill={BRANCH} />
      <circle cx="24.5" cy="12.5" r="4.3" fill={BRANCH} />
    </svg>
  )
}
