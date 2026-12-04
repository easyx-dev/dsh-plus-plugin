/**
 * The panel's stylesheet, injected into the document by the bundle itself.
 *
 * A client plugin bundle has no CSS pipeline: the platform module table is
 * frozen, and a stylesheet import would need one this package does not have.
 * Injecting one `<style>` element at activation is the smallest thing that
 * works, and it keeps the plugin removable — deactivation removes the tag with
 * the rest of the fiber's effects.
 *
 * The tree block below is deliberately a copy of the workspace file tree's
 * metrics (ui-sidebar-files FilesBody.module.css): the 38px header, the 5px/10px
 * row inset, the 18px indent per level, the same hover fill, the tertiary folder
 * glyph. Two trees in one column should not feel like two products. The diff
 * itself is not styled here at all — it is the platform's own block, which
 * carries its own sheet.
 *
 * Every colour is a theme token (`--dsw-alias-*`), so the panel follows the
 * application's light/dark switch without reading it.
 */

/** Identifies this plugin's stylesheet, both for de-duplication and for removal. */
export const STYLE_ELEMENT_ID = 'dsh-git'

/** The panel's whole stylesheet. */
const CSS = `
.dpg-root { display: flex; flex-direction: column; box-sizing: border-box; width: 100%; height: 100%; min-height: 0; color: var(--dsw-alias-label-primary); font-size: var(--dsh-content-font-size-secondary, 13px); line-height: 1.5; }

/* The pane's strip height, matching the file tree's header so switching tabs
   does not move the content down or up. */
.dpg-header { display: flex; flex: 0 0 auto; gap: 4px; align-items: center; box-sizing: border-box; height: 38px; padding: 0 6px 0 16px; border-bottom: 0.5px solid var(--dsw-alias-border-l3); }
.dpg-repo { display: flex; min-width: 0; align-items: center; gap: 6px; color: var(--dsw-alias-label-tertiary); }
.dpg-repoName { min-width: 0; overflow: hidden; color: var(--dsw-alias-label-primary); font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
.dpg-branch { flex: 0 0 auto; overflow: hidden; color: var(--dsw-alias-label-secondary); font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
.dpg-divergence { flex: 0 0 auto; color: var(--dsw-alias-label-tertiary); font-size: 12px; }
.dpg-spacer { flex: 1 1 auto; min-width: 0; }
.dpg-tool { display: inline-flex; flex: 0 0 auto; align-items: center; justify-content: center; width: 24px; height: 24px; padding: 0; color: var(--dsw-alias-label-secondary); background: transparent; border: 0; border-radius: var(--dsw-radius-md); cursor: pointer; }
.dpg-tool:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-interactive-bg-hover); }

/* The panel is one column now that comparisons are their own tabs: the tree
   takes the whole width, which is what lets a deep path stay readable in a
   column the reader may have dragged narrow. */
.dpg-body { display: flex; flex: 1 1 auto; flex-direction: column; min-height: 0; }
.dpg-scroll { flex: 1 1 auto; min-height: 0; overflow: auto; }
/* The tree's own scroller keeps the workspace tree's 2px bar inset and stable
   gutter so rows do not shift when the list starts overflowing. */
.dpg-tree { margin-right: 2px; padding: 8px 0 8px 8px; scrollbar-gutter: stable; }
.dpg-tree::-webkit-scrollbar-track { margin: 2px; }

.dpg-level { margin: 0; padding: 0; list-style: none; }
/* Every nested level indents by one step, as the file tree's does. */
.dpg-level .dpg-level { padding-left: 18px; }
.dpg-item { margin: 0; padding: 0; }

.dpg-row { display: flex; gap: 6px; align-items: center; box-sizing: border-box; width: 100%; min-width: 0; padding: 5px 10px; color: inherit; font: inherit; text-align: left; background: transparent; border: 0; border-radius: var(--dsw-radius-md); cursor: pointer; }
.dpg-row:hover { background: var(--dsw-alias-interactive-bg-hover); }
.dpg-row[aria-selected='true'] { background: var(--dsw-alias-interactive-bg-active); }
/* The folder glyph rides the tertiary ink, as the workspace tree's does. */
.dpg-icon { flex: 0 0 auto; color: var(--dsw-alias-label-tertiary); }
.dpg-fileIcon { flex: 0 0 auto; }
.dpg-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dpg-count { flex: 0 0 auto; color: var(--dsw-alias-label-tertiary); font-size: 12px; }
/* A directory's disclosure caret, between the indent and the folder glyph. It is
   the tree's own affordance; the file tree draws one at the same slot. */
.dpg-caret { flex: 0 0 auto; width: 12px; color: var(--dsw-alias-label-tertiary); }

/* The header's controls: the product's split-button pill — a hairline 24px group
   with segments divided by a 0.5px rule — so the view choice and the reload read
   as one control row rather than a segmented widget beside a round icon button. */
.dpg-pill { display: inline-flex; flex: 0 0 auto; align-items: stretch; box-sizing: border-box; height: 24px; overflow: hidden; border: 0.5px solid var(--dsw-alias-border-l4); border-radius: var(--dsw-radius-sm); }
.dpg-pill + .dpg-pill { margin-left: 6px; }
.dpg-pillSegment { display: inline-flex; align-items: center; justify-content: center; padding: 3px 8px; color: var(--dsw-alias-label-secondary); font-family: var(--dsw-font-family); font-size: 11px; line-height: 16px; white-space: nowrap; background: none; border: 0; cursor: pointer; }
.dpg-pillSegment + .dpg-pillSegment { border-left: 0.5px solid var(--dsw-alias-border-l4); }
/* The chosen segment is the pill's only fill, which is how the product marks a
   pressed state in a split button. */
.dpg-pillSegment[aria-pressed='true'] { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-interactive-bg-hover); }
.dpg-pillSegment:hover:not([aria-pressed='true']), .dpg-pillSegment:focus-visible { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-interactive-bg-hover); }
.dpg-pillIcon { padding: 3px 5px; }
.dpg-pillIcon svg { width: 15px; height: 15px; }
/* A submodule is not a file to compare but a repository to open, so its row says
   what state it is in rather than how many lines changed. */
.dpg-submoduleState { flex: 0 0 auto; color: var(--dsw-alias-label-tertiary); font-size: 12px; white-space: nowrap; }
.dpg-submoduleState[data-git-submodule-state] { max-width: 45%; overflow: hidden; text-overflow: ellipsis; }
/* A submodule's contents, nested one level under the row that names it. The left
   rule is what says "this belongs to that row" now that the row is a disclosure
   rather than a place we navigated to. */
.dpg-submoduleBody { margin-left: 9px; padding-left: 9px; border-left: 0.5px solid var(--dsw-alias-border-l3); }
.dpg-added { flex: 0 0 auto; color: var(--dsw-alias-state-success-primary); font-size: 12px; }
.dpg-deleted { flex: 0 0 auto; color: var(--dsw-alias-state-error-primary); font-size: 12px; }
.dpg-mark { flex: 0 0 auto; width: 12px; font-size: 12px; font-weight: 600; text-align: center; }
.dpg-mark-add { color: var(--dsw-alias-state-success-primary); }
.dpg-mark-del { color: var(--dsw-alias-state-error-primary); }
.dpg-mark-mod { color: var(--dsw-alias-state-warn-primary); }

/* A group header is a section divider, not a row: its name sits on the left and
   what the group adds up to on the right, on the same 10px inset the rows use so
   the two columns line up. */
.dpg-group { display: block; }
.dpg-group + .dpg-group { margin-top: 2px; }
.dpg-groupLabel { display: flex; gap: 8px; align-items: baseline; padding: 8px 10px 3px; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 16px; }
/* Every group after the first opens with a hairline, so a long list reads as
   sections instead of one continuous column of rows. */
.dpg-group + .dpg-group > .dpg-groupLabel { margin-top: 2px; padding-top: 10px; border-top: 0.5px solid var(--dsw-alias-border-l1); }
.dpg-groupName { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dpg-groupMeta { display: inline-flex; flex: 0 0 auto; gap: 6px; align-items: baseline; font-variant-numeric: tabular-nums; }
.dpg-groupCount { color: var(--dsw-alias-label-tertiary); }

.dpg-commit { display: flex; flex-direction: column; gap: 1px; align-items: flex-start; width: 100%; padding: 5px 10px; color: inherit; font: inherit; text-align: left; background: transparent; border: 0; border-radius: var(--dsw-radius-md); cursor: pointer; }
.dpg-commit:hover { background: var(--dsw-alias-interactive-bg-hover); }
/* The subject shares its line with the disclosure caret, the way a directory row
   shares its line with the folder glyph. */
.dpg-commitHead { display: flex; gap: 6px; align-items: center; width: 100%; min-width: 0; }
.dpg-subject { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* A commit's opened contents, nested under the row that names it. */
.dpg-commitOpen { margin-left: 9px; padding-left: 9px; border-left: 0.5px solid var(--dsw-alias-border-l3); }
.dpg-meta { width: 100%; overflow: hidden; color: var(--dsw-alias-label-tertiary); font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
.dpg-refs { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 2px; }
.dpg-ref { padding: 0 4px; color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-interactive-bg-hover); border-radius: 3px; font-size: 11px; }

.dpg-note { margin: 0; padding: 3px 10px; color: var(--dsw-alias-label-tertiary); font-size: 12px; }
/* A failure is the one line the reader must not skim past. */
.dpg-noteError { color: var(--dsw-alias-state-error-primary); }
/* The same line, inside the comparison pane, where the pane owns the padding. */
.dpg-paneNote { padding: 8px 16px; }
.dpg-state { display: flex; flex: 1 1 auto; flex-direction: column; padding: 12px 10px; }
.dpg-stateLine { margin: 0; color: var(--dsw-alias-label-secondary); line-height: 1.6; }
.dpg-more { display: block; width: 100%; padding: 6px 10px; color: var(--dsw-alias-link); font: inherit; font-size: 12px; text-align: left; background: transparent; border: 0; cursor: pointer; }
.dpg-more:hover { text-decoration: underline; }

/* The comparison tab: the same layout DSH's own review tab uses, so the two read
   as one surface. Geometry and colour tokens are carried over deliberately —
   3.5em number gutters, 22px rows, the diff fill/gutter/marker aliases. */
/* height:100% is what makes the pane own the scroll: without it the body sizes to
   its content and long comparisons leak past the tab instead of scrolling in it. */
.dpg-diffRoot { --diff-empty-fill: color-mix(in srgb, var(--dsw-alias-interactive-bg-hover) 50%, transparent); display: flex; flex-direction: column; box-sizing: border-box; width: 100%; height: 100%; min-height: 0; color: var(--dsw-alias-label-primary); }
.dpg-diffStatus { display: flex; gap: 12px; align-items: center; margin: 0; padding: 16px; color: var(--dsw-alias-label-secondary); font-size: 13px; }
/* The comparison's own 38px header: the file name, its counts, and the tools — the
   same strip DSH's review tab puts above a comparison. */
.dpg-diffHeader { display: flex; flex: 0 0 auto; gap: 6px; align-items: center; box-sizing: border-box; height: 38px; padding: 0 6px 0 8px; border-bottom: 0.5px solid var(--dsw-alias-border-l3); }
.dpg-diffPath { flex: 0 1 auto; min-width: 0; overflow: hidden; font-size: 12px; line-height: 20px; text-overflow: ellipsis; white-space: nowrap; }
/* The counts are code-shaped numbers, so they ride the code family: proportional
   digits make "+7" and "-3" sit at different widths from commit to commit. */
.dpg-diffCounts { display: inline-flex; flex: none; gap: 6px; align-items: center; min-width: 0; margin-right: auto; color: var(--dsw-alias-label-tertiary); font-family: var(--ds-font-family-code); font-size: 12px; line-height: 20px; }
.dpg-diffTools { display: inline-flex; flex: none; gap: 2px; align-items: center; margin-left: auto; }
.dpg-diffTool { display: inline-flex; flex: none; align-items: center; justify-content: center; width: 28px; height: 28px; padding: 6px; color: var(--dsw-alias-label-secondary); background: transparent; border: 0; border-radius: var(--dsw-radius-sm); cursor: pointer; }
/* The glyphs are 15px inside a 28px hit target, as the review tab's tools are; at
   their intrinsic size they read as heavier than every other control in the row. */
.dpg-diffTool svg { width: 15px; height: 15px; }
.dpg-diffTool:hover:not(:disabled), .dpg-diffTool[aria-pressed='true'] { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-interactive-bg-hover); }
/* The pressed split toggle reads as "columns", so the glyph turns with it. */
.dpg-diffTool[aria-pressed='true'] .dpg-compareIcon { transform: rotate(90deg); }

.dpg-diffBody { display: flex; flex: 1 1 auto; flex-direction: column; min-height: 0; padding: 8px 0 16px; overflow: auto; font: var(--dsw-font-markdown-code-block); }
/* One intrinsic-width track keeps every hunk and row painted across the
   scrollable content, so a long line can be scrolled to instead of clipped. */
.dpg-diffBody[data-review-view='unified']:not([data-review-wrap]), .dpg-diffColumn { display: grid; grid-template-columns: minmax(max-content, 100%); align-content: start; }
.dpg-diffColumns { display: grid; flex: 1 1 auto; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); min-height: 0; }
/* Each pane scrolls, and the two are kept in step on both axes by the body. */
.dpg-diffColumn { min-width: 0; overflow-x: scroll; overscroll-behavior: none; }
.dpg-diffColumn + .dpg-diffColumn { border-left: 0.5px solid var(--dsw-alias-border-l3); }
.dpg-diffHunk { margin-bottom: 8px; }
.dpg-diffHunkHeader { padding: 4px 16px; color: var(--dsw-alias-label-tertiary); white-space: pre; }
.dpg-diffNote { margin: 0; padding: 4px 16px 8px; color: var(--dsw-alias-label-tertiary); font: var(--dsw-font-xs-13); }
.dpg-diffLine { display: grid; grid-template-columns: 3.5em 3.5em 1.2em minmax(0, 1fr); box-sizing: border-box; min-height: 22px; line-height: 22px; white-space: pre; }
.dpg-diffSplitLine { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); min-height: 22px; line-height: 22px; white-space: pre; }
.dpg-diffSideLine { display: grid; grid-template-columns: 3.5em max-content; box-sizing: border-box; min-width: 100%; width: max-content; min-height: 22px; line-height: 22px; white-space: pre; }
.dpg-diffCell { display: grid; grid-template-columns: 3.5em minmax(0, 1fr); box-sizing: border-box; min-width: 0; }
.dpg-diffCell + .dpg-diffCell { border-left: 0.5px solid var(--dsw-alias-border-l3); }
.dpg-diffNumber { padding-right: 8px; color: var(--dsw-alias-label-tertiary); text-align: right; user-select: none; }
.dpg-diffSign { text-align: center; user-select: none; }
.dpg-diffText { padding-right: 16px; }
/* Wrapped: the row grows and long tokens break, on both layouts. */
.dpg-diffBody[data-review-wrap] .dpg-diffLine, .dpg-diffBody[data-review-wrap] .dpg-diffSplitLine { white-space: pre-wrap; }
.dpg-diffBody[data-review-wrap] .dpg-diffText { overflow-wrap: anywhere; }
.dpg-diff-add { --diff-gutter-fill: var(--dsw-alias-file-diff-added-gutter); --diff-marker: var(--dsw-alias-file-diff-added-marker); background: var(--dsw-alias-file-diff-added-bg); }
.dpg-diff-del { --diff-gutter-fill: var(--dsw-alias-file-diff-deleted-gutter); --diff-marker: var(--dsw-alias-file-diff-deleted-marker); background: var(--dsw-alias-file-diff-deleted-bg); }
/* The numbered gutter picks up the fill, and the marker is also a 3px inset bar
   on the leading cell — the same double cue DSH's own diff draws. */
.dpg-diff-add .dpg-diffNumber, .dpg-diff-del .dpg-diffNumber { background: var(--diff-gutter-fill); color: var(--diff-marker); }
.dpg-diff-add .dpg-diffNumber:first-child, .dpg-diff-del .dpg-diffNumber:first-child { box-shadow: inset 3px 0 0 var(--diff-marker); }
.dpg-diff-add .dpg-diffSign, .dpg-diff-del .dpg-diffSign { color: var(--diff-marker); }
.dpg-diff-context .dpg-diffText { color: var(--dsw-alias-label-secondary); }
.dpg-diffEmpty { background: var(--diff-empty-fill); }
/* A commit message's body: the one place in this panel where the reader may be
   reading prose rather than a path, so it wraps instead of truncating. */
.dpg-commitMessage { padding: 2px 10px 6px; white-space: pre-wrap; word-break: break-word; }
`


/**
 * Install the stylesheet once, and return the effect that removes it.
 *
 * The tag is looked up by id before it is created: a plugin can be composed
 * twice (a reload replaces its fiber), and a second copy would leak a duplicate
 * rule set per reload.
 *
 * @returns a disposer removing the tag this call installed.
 */
export function installStyles(): () => void {
  const existing = document.querySelector(`style[data-plugin-css="${STYLE_ELEMENT_ID}"]`)
  if (existing !== null) return () => {}

  const tag = document.createElement('style')
  tag.dataset.pluginCss = STYLE_ELEMENT_ID
  tag.textContent = CSS
  document.head.appendChild(tag)
  return () => { tag.remove() }
}
