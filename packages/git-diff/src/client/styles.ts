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
 * body is not styled here at all — it is the diff component's own sheet, mapped
 * onto our tokens by the chunk (see diff-theme.ts).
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

/* The panel is two panes sharing one column, as the workbench is: the list keeps
   a fixed width (the reader may drag it) and the comparison takes the rest. The
   divider belongs to the split, not to either pane, so it is drawn once. */
.dpg-split { display: flex; flex: 1 1 auto; align-items: stretch; min-height: 0; }
.dpg-list { display: flex; flex: 0 0 auto; flex-direction: column; min-width: 0; min-height: 0; }
.dpg-detail { display: flex; flex: 1 1 auto; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden; }
/* The divider is a 9px hit area straddling the seam; the visible hairline is
   drawn inside it, so the two panes read as one surface with a rule between. */
.dpg-divider { position: relative; flex: 0 0 auto; width: 9px; cursor: col-resize; touch-action: none; }
.dpg-divider::after { position: absolute; top: 0; bottom: 0; left: 4px; width: 0.5px; content: ''; background: var(--dsw-alias-border-l3); }
.dpg-divider:hover::after, .dpg-divider:focus-visible::after { background: var(--dsw-alias-border-l4); }
.dpg-divider:focus-visible { outline: none; }
/* While the reader drags, the pointer must not select text in either pane. */
.dpg-divider:active { cursor: col-resize; }
.dpg-scroll { flex: 1 1 auto; min-height: 0; overflow: auto; }
/* The tree's own scroller keeps the workspace tree's 2px bar inset and stable
   gutter so rows do not shift when the list starts overflowing. */
.dpg-tree { margin-right: 2px; padding: 8px 0 8px 8px; scrollbar-gutter: stable; }
.dpg-tree::-webkit-scrollbar-track { margin: 2px; }
/* A re-read in flight: a hairline under the header, never a blanked panel. */
.dpg-root[data-git-busy] .dpg-header { box-shadow: inset 0 -1px 0 var(--dsw-alias-interactive-bg-hover); }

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
/* The glyphs are 15px inside the pill's 24px segment: at their intrinsic size they
   read as heavier than every other control in the header row. */
.dpg-pillIcon svg { width: 15px; height: 15px; }
/* A submodule is folded into the tree as an ordinary directory; what sets it apart
   is the mark, not a section of its own. The glyph rides the tertiary ink, like
   every other row's, and the badge is a hairline capsule rather than a colour — a
   coloured chip would shout louder than the file rows it sits among. */
.dpg-submoduleGlyph { color: var(--dsw-alias-label-tertiary); }
.dpg-submoduleBadge { flex: 0 0 auto; padding: 0 4px; color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 14px; border: 0.5px solid var(--dsw-alias-border-l4); border-radius: 3px; }
/* A directory's letters: the statuses present underneath it, so a closed folder
   still says what changed inside without opening it. */
.dpg-dirMarks { display: inline-flex; flex: 0 0 auto; gap: 1px; }
/* A comparison inside a commit's file list sits in its own card so the reader can
   tell one file's hunks from the next: the commit pane stacks many of them. */
.dpg-commitPane { display: flex; flex-direction: column; min-height: 0; }
.dpg-commitHash { flex: 0 0 auto; color: var(--dsw-alias-label-tertiary); font-family: var(--dsw-font-family); font-size: 12px; }
.dpg-commitMeta { display: flex; flex: 0 0 auto; flex-wrap: wrap; gap: 8px; margin: 0; padding: 4px 16px 0; color: var(--dsw-alias-label-secondary); font-size: 12px; }
.dpg-commitBody { flex: 0 0 auto; max-height: 160px; margin: 4px 16px 0; padding: 6px 8px; overflow: auto; color: var(--dsw-alias-label-secondary); font-family: var(--dsw-font-markdown-code-block-font-family); font-size: 12px; line-height: 1.5; white-space: pre-wrap; background: var(--dsw-alias-bg-layer-1); border-radius: var(--dsw-radius-sm); }
.dpg-commitFiles { display: flex; flex: 1 1 auto; flex-direction: column; min-height: 0; padding: 8px 8px 16px; overflow: auto; }
.dpg-commitFile { margin-bottom: 10px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: var(--dsw-radius-md); }
.dpg-commitFileHead { position: sticky; top: 0; z-index: 1; padding: 5px 10px; background: var(--dsw-alias-bg-layer-1); border-bottom: 0.5px solid var(--dsw-alias-border-l3); border-radius: var(--dsw-radius-md) var(--dsw-radius-md) 0 0; font-size: 12px; }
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

/* The comparison surface: the header strip and the chunk's host. The comparison
   body itself is drawn by the diff component, whose own sheet and token mapping
   are installed by the chunk (see packages/git-diff/src/client/diff-theme.ts). */
/* height:100% is what makes the pane own the scroll: without it the body sizes to
   its content and long comparisons leak past the tab instead of scrolling in it. */
.dpg-single { display: flex; flex-direction: column; box-sizing: border-box; width: 100%; height: 100%; min-height: 0; color: var(--dsw-alias-label-primary); }
.dpg-singleBody { display: flex; flex: 1 1 auto; flex-direction: column; min-height: 0; overflow: auto; }
.dpg-diffStatus { display: flex; gap: 12px; align-items: center; margin: 0; padding: 16px; color: var(--dsw-alias-label-secondary); font-size: 13px; }
/* The comparison's identity row: the file name and its counts. The layout
   controls live in the panel header, so this strip only says *what* is being
   compared — the same division DSH's review tab draws. */
.dpg-diffHeader { display: flex; flex: 0 0 auto; gap: 6px; align-items: center; box-sizing: border-box; height: 38px; padding: 0 6px 0 8px; border-bottom: 0.5px solid var(--dsw-alias-border-l3); }
.dpg-diffPath { flex: 0 1 auto; min-width: 0; overflow: hidden; font-size: 12px; line-height: 20px; text-overflow: ellipsis; white-space: nowrap; }
/* The counts are code-shaped numbers, so they ride the code family: proportional
   digits make "+7" and "-3" sit at different widths from commit to commit. */
.dpg-diffCounts { display: inline-flex; flex: none; gap: 6px; align-items: center; min-width: 0; margin-right: auto; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 20px; }
.dpg-diffNote { margin: 0; padding: 4px 16px 8px; color: var(--dsw-alias-label-tertiary); font-size: 12px; }

/* The "all changes" stack: one card per file, folded by its own header. The card
   header is sticky so a long comparison still says which file it belongs to. */
.dpg-stack { padding: 8px 8px 16px; }
.dpg-card { margin-bottom: 10px; overflow: visible; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: var(--dsw-radius-md); }
.dpg-cardHead { position: sticky; top: 0; z-index: 1; display: flex; gap: 6px; align-items: center; box-sizing: border-box; width: 100%; padding: 6px 8px; color: inherit; font: inherit; text-align: left; background: var(--dsw-alias-bg-layer-1); border: 0; border-radius: var(--dsw-radius-md); cursor: pointer; }
.dpg-cardHead:hover { background: var(--dsw-alias-interactive-bg-hover); }
.dpg-cardBody { min-height: 0; border-top: 0.5px solid var(--dsw-alias-border-l3); }
/* A card whose body has not started loading yet; it is replaced as soon as it is
   near the viewport, so a placeholder is all it needs to be. */
.dpg-skeleton { height: 52px; margin: 8px; border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-interactive-bg-hover); }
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
