/**
 * The panel's state, one instance per Session.
 *
 * A hand-rolled observable rather than a slot store: a store declared on the
 * `sidebar.right.pane.tab` registration is minted per tab, and this panel's
 * state is per *Session* — switching tabs or sessions should not lose a loaded
 * tree, and a second tab of the same kind should see the same repository. The
 * plugin therefore holds one instance per Session id and hands it to the body,
 * the same shape `ui-sidebar-files` avoids only because its tree is genuinely
 * per-tab.
 *
 * What it holds is deliberately small: the working state, which nodes of the tree
 * the reader has closed, and which list is showing. Comparisons are *not* here —
 * each one is its own tab, read and cached by the tab's own store, so this one
 * never grows with the number of files looked at.
 *
 * Every read is a small state machine — idle, loading, ready, failed — so the
 * component never has to distinguish "not asked yet" from "asked and got
 * nothing", which is exactly the distinction a panel like this keeps getting
 * wrong.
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

/** Which list the panel shows. */
export type GitView = 'changes' | 'history'

/** One Session's panel state. */
export interface GitState {
  readonly status: Load<GitStatusResult>
  readonly view: GitView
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
    view: 'changes',
    collapsed: new Set<string>(),
  }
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

  /** Mark the working state as being read. */
  beginStatus(): void {
    this.patch({ status: { kind: 'loading' } })
  }

  /**
   * Record the working state.
   * @param value - the status route's answer.
   */
  endStatus(value: GitStatusResult): void {
    this.patch({ status: { kind: 'ready', value } })
  }

  /**
   * Record a failed status read.
   * @param error - why the read failed.
   */
  failStatus(error: GitFailure): void {
    this.patch({ status: { kind: 'failed', error } })
  }

  /**
   * Switch the visible list.
   * @param view - the list to show.
   */
  setView(view: GitView): void {
    this.patch({ view })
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
