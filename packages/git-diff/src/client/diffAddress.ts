/**
 * What a comparison in the right pane is addressed by.
 *
 * There is no resource address any more: the comparison is the detail of a
 * selected row inside the panel, not a tab of its own. What survives here is the
 * *identity* of a comparison — which file, which side, and which repository
 * node — held in one place so the panel, its store and the diff surface all mean
 * the same thing by "the current comparison".
 */

import type { GitDiffSource } from './payload.js'

/**
 * One comparison, inside one Session.
 *
 * `source` is the side being compared: the working tree against the index
 * (`worktree`), the index against `HEAD` (`staged`), or a commit against its
 * first parent (`commit`). A path inside a submodule is spelled from *this*
 * repository's root — that is the one path space the tree and the routes share,
 * and the Host resolves the submodule from its own change set — so there is no
 * second, submodule-relative path to carry here.
 */
export interface DiffTarget {
  readonly file: string
  readonly source: GitDiffSource
  /** Revision being compared against; present only for `source: 'commit'`. */
  readonly commit?: string
}

/**
 * A stable key for one comparison.
 *
 * Used to re-mount the diff surface when — and only when — the comparison
 * changes: the component parses its patch once, so an ordinary re-render or a
 * poll of the list must keep the same key, while switching files must not.
 *
 * @param target - the comparison.
 * @returns a key that differs exactly when the comparison does.
 */
export function diffKey(target: DiffTarget): string {
  return [target.file, target.source, target.commit ?? ''].join(':')
}
