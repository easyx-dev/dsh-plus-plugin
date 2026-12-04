/**
 * Structured hunks → one unified-patch string.
 *
 * The diff component (`@git-diff-view/react`, the same one ucode uses) parses a
 * whole patch document: its `hunks` input is a list where **each element is
 * parsed as a complete diff**, so the whole comparison goes in as one element.
 * The `---` / `+++` pair is what lets its parser name the file and pick a
 * grammar; the hunks carry their own `@@` headers from the Host, so nothing is
 * re-diffed on the client.
 *
 * This mirrors ucode's `business/workbench/git/git-patch.ts`.
 */

import type { GitDiffHunk } from './payload.js'

/** One hunk's `@@` header, rebuilt the way git prints it. */
export function hunkHeader(hunk: GitDiffHunk): string {
  return '@@ -' + String(hunk.oldStart) + ',' + String(hunk.oldLines)
    + ' +' + String(hunk.newStart) + ',' + String(hunk.newLines) + ' @@'
}

/**
 * Render one file's hunks as a patch document.
 *
 * The Host sends each line with its ` `/`+`/`-` marker already attached, which
 * is exactly the patch body — the marker is not re-derived from the line kind.
 *
 * @param file - repository-relative path, used for the `a/` and `b/` headers.
 * @param hunks - the comparison's hunks, in file order.
 * @returns the patch text, or the empty string when there is nothing to draw.
 */
export function hunkPatchText(file: string, hunks: readonly GitDiffHunk[]): string {
  if (hunks.length === 0) return ''
  return [
    '--- a/' + file,
    '+++ b/' + file,
    // Every line arrives already prefixed with its ` `/`+`/`-` marker.
    ...hunks.flatMap(hunk => [hunkHeader(hunk), ...hunk.lines]),
  ].join('\n')
}
