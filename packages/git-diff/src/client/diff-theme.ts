/**
 * The comparison component's palette, mapped onto DSH's semantic tokens.
 *
 * `@git-diff-view/react` draws itself from a group of `--diff-*` custom
 * properties. This is ucode's `styles/third-party.css` mapping carried over: the
 * same variables, pointed at `--dsw-alias-*` tokens — including the file-diff
 * tokens DSH already uses for its own review surface, so the two comparisons in
 * the product are one colour system.
 *
 * A few corrections ride along because the library writes values inline and the
 * document must win:
 *
 *   - its monospace stack is written on each row, which loses CJK alignment on
 *     Windows; `--dsw-font-markdown-code-block` replaces it with `!important`;
 *   - it paints line text black/white regardless of theme;
 *   - it sets the unified line-number column to half opacity.
 *
 * This mirrors ucode's `business/markdown/patch-diff.tsx` + `styles/third-party.css`.
 */

/** Identifies the injected stylesheet, for de-duplication. */
export const DIFF_STYLE_ELEMENT_ID = 'dsh-git-diff-view'

/** The token mapping and corrections, appended after the library's own sheet. */
export const diffThemeCss = `
.diff-tailwindcss-wrapper[data-theme] .diff-style-root {
  --diff-border--: var(--dsw-alias-border-l3);
  --diff-plain-content--: transparent;
  --diff-expand-content--: var(--dsw-alias-bg-layer-1);
  --diff-empty-content--: var(--dsw-alias-bg-layer-1);
  --diff-plain-lineNumber--: transparent;
  --diff-expand-lineNumber--: var(--dsw-alias-bg-layer-1);
  --diff-plain-lineNumber-color--: var(--dsw-alias-label-tertiary);
  --diff-expand-lineNumber-color--: var(--dsw-alias-label-tertiary);
  --diff-hunk-content--: var(--dsw-alias-interactive-bg-hover);
  --diff-hunk-content-color--: var(--dsw-alias-label-tertiary);
  --diff-hunk-lineNumber--: var(--dsw-alias-interactive-bg-hover);
  --diff-hunk-lineNumber-hover--: var(--dsw-alias-border-l4);
  --diff-add-content--: var(--dsw-alias-file-diff-added-bg);
  --diff-add-content-highlight--: var(--dsw-alias-file-diff-added-marker);
  --diff-add-lineNumber--: var(--dsw-alias-file-diff-added-gutter);
  --diff-del-content--: var(--dsw-alias-file-diff-deleted-bg);
  --diff-del-content-highlight--: var(--dsw-alias-file-diff-deleted-marker);
  --diff-del-lineNumber--: var(--dsw-alias-file-diff-deleted-gutter);
  --diff-add-widget--: var(--dsw-alias-state-success-primary);
  --diff-add-widget-color--: var(--dsw-alias-label-on-color);
}
.diff-tailwindcss-wrapper [class*="-diff-table-wrapper"] {
  font-family: var(--dsw-font-markdown-code-block-font-family) !important;
}
.diff-tailwindcss-wrapper[data-theme] [data-state="diff"],
.diff-tailwindcss-wrapper[data-theme] [data-state="plain"],
.diff-tailwindcss-wrapper[data-theme] [data-state="hunk"] {
  color: var(--dsw-alias-label-primary);
}
.diff-tailwindcss-wrapper .opacity-\[0\.5\] {
  opacity: 1;
}
/* The component draws its own frame; the tab already has a header. */
.diff-tailwindcss-wrapper { height: 100%; }
.dsh-git-diff-host { box-sizing: border-box; width: 100%; min-height: 0; }
`;
