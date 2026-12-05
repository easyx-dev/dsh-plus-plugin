/**
 * The panel's state, one instance per Session.
 *
 * A hand-rolled observable rather than a slot store: a store declared on the
 * `sidebar.right.pane.tab` registration is minted per tab, and this panel's
 * state is per *Session* — switching tabs or sessions should not lose a loaded
 * tree, and a second tab of the same kind should see the same repository. The
 * plugin therefore holds one instance per Session id and hands it to the body.
 *
 * What it holds is deliberately small: the working state, which view is showing,
 * which file (or commit) the right pane is comparing, and which tree nodes the
 * reader closed. Comparisons themselves are *not* here — the right pane reads
 * the one file it shows, so this store never grows with the number of files
 * looked at.
 *
 * ## Why a refresh does not clear the loaded state
 *
 * The panel polls the repository while it is visible (`gitAutoRefreshMs`). If a
 * re-read flipped the state back to `loading`, every poll would blank the tree
 * and the comparison — a flash every few seconds. `beginStatus()` therefore
 * keeps the previous value and only marks the read as in flight; the body shows
 * that as a subtle busy hint, never as an empty panel.
 */

import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { GitFailure } from './api.js'
import type { GitStatusResult } from './payload.js'

/** A read's lifecycle. */
export type Load<T> =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly value: T }
  | { readonly kind: 'failed'; readonly error: GitFailure }

/** Which list the left pane shows: the working tree or the commit log. */
export type GitView = 'changes' | 'history'

/** What the right pane compares. */
export type GitSelection =
  | {
    readonly kind: 'file'
    /**
     * Repository-relative path, as the tree listed it.
     *
     * A path inside a submodule is spelled from *this* repository's root, which
     * is the only path space the tree and the routes share: the Host resolves
     * the submodule itself, from the change set it produced.
     */
    readonly file: string
    /** Which side the comparison reads. */
    readonly source: 'worktree' | 'staged'
  }
  | {
    /** A commit whose metadata and changed files the right pane shows. */
    readonly kind: 'commit'
    readonly hash: string
  }

/** One Session's panel state. */
export interface GitState {
  readonly status: Load<GitStatusResult>
  /** Whether a re-read is in flight; the previous `status` stays readable. */
  readonly refreshing: boolean
  readonly view: GitView
  /** What the right pane shows, or `undefined` for the empty hint. */
  readonly selection: GitSelection | undefined
  /**
   * The tree's closed nodes, keyed by the repository they belong to.
   *
   * A change set is small and the reason to open the panel is to see *what*
   * changed, so the tree starts fully open and this set is the exception: a node
   * is recorded here only after the reader closed it. Keying by the repository as
   * well as the path matters because a directory inside a submodule and one in
   * the parent can share a name.
   */
  readonly collapsed: ReadonlySet<string>
}

/** Initial state for one Session. */
function initialState(): GitState {
  return {
    status: { kind: 'idle' },
    refreshing: false,
    view: 'changes',
    selection: undefined,
    collapsed: new Set<string>(),
  }
}

/** What two selections are, for "is this already the one on screen". */
function sameSelection(left: GitSelection | undefined, right: GitSelection | undefined): boolean {
  if (left === right) return true
  if (left === undefined || right === undefined) return false
  if (left.kind === 'commit' || right.kind === 'commit') {
    return left.kind === 'commit' && right.kind === 'commit' && left.hash === right.hash
  }
  return left.file === right.file && left.source === right.source
}

/**
 * One Session's panel state and the writes the body performs on it.
 *
 * Reads are issued by the caller (the component, which owns the `AbortSignal`)
 * and their outcomes are reported back here, so this class holds no transport
 * knowledge and stays testable without a network.
 */
export class GitStore implements ObservableSnapshot<GitState> {
  private state: GitState = initialState()
  private readonly listeners = new Set<() => void>()

  /** @returns the current snapshot. */
  getSnapshot(): GitState {
    return this.state
  }

  /**
   * Subscribe to state changes.
   * @param listener - called after each change.
   * @returns unsubscribe.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Replace the state and notify. */
  private set(next: GitState): void {
    this.state = next
    for (const listener of [...this.listeners]) listener()
  }

  /** Patch one field of the state and notify. */
  private patch(change: Partial<GitState>): void {
    this.set({ ...this.state, ...change })
  }

  /**
   * Mark the working state as being re-read **without** dropping what is on
   * screen: a poll must not blank the panel.
   */
  beginStatus(): void {
    if (this.state.refreshing) return
    // No status yet is the one case where "loading" is the honest answer.
    this.patch(this.state.status.kind === 'idle'
      ? { status: { kind: 'loading' }, refreshing: true }
      : { refreshing: true })
  }

  /**
   * Record the working state.
   * @param value - the status route's answer.
   */
  endStatus(value: GitStatusResult): void {
    this.patch({ status: { kind: 'ready', value }, refreshing: false })
  }

  /**
   * Record a failed status read.
   *
   * A failed *refresh* keeps the previous value: the repository was readable a
   * moment ago, and replacing a good tree with an error line is worse than
   * showing a stale one with the busy hint cleared.
   *
   * @param error - why the read failed.
   */
  failStatus(error: GitFailure): void {
    this.patch(this.state.status.kind === 'ready'
      ? { refreshing: false }
      : { status: { kind: 'failed', error }, refreshing: false })
  }

  /**
   * Switch the visible list.
   * @param view - the list to show.
   */
  setView(view: GitView): void {
    if (view === this.state.view) return
    this.patch({ view })
  }

  /**
   * Show one comparison (or one commit) in the right pane.
   *
   * Selecting what is already shown is a no-op rather than a new state object:
   * every store commit re-renders both panes, and re-selecting a row should not
   * reset the comparison's scroll position.
   *
   * @param selection - what to compare, or `undefined` to clear.
   */
  select(selection: GitSelection | undefined): void {
    if (sameSelection(this.state.selection, selection)) return
    this.patch({ selection })
  }

  /**
   * Close or reopen one node of the tree — a directory or a submodule.
   *
   * The set holds the *closed* nodes, so a key that is present is the one being
   * reopened.
   *
   * @param key - the node's key, which carries the repository it belongs to.
   */
  toggleCollapsed(key: string): void {
    const collapsed = new Set(this.state.collapsed)
    if (collapsed.has(key)) collapsed.delete(key)
    else collapsed.add(key)
    this.patch({ collapsed })
  }
}
