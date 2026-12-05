/**
 * How comparisons are drawn, remembered across tabs.
 *
 * Two choices — side-by-side or unified, and whether long lines wrap — belong to
 * the reader, not to one tab: switching from one file to the next should keep
 * them. ucode keeps the same pair in `localStorage` behind a module-level store;
 * this does the same, with the storage calls guarded so a private-mode browser
 * (or a test with no DOM) falls back to the defaults instead of throwing.
 */

import { useSyncExternalStore } from 'react'

/** Either layout. */
export type DiffMode = 'unified' | 'split'

/** The defaults: side-by-side (a diff is a before/after read) and no wrapping. */
export const DEFAULT_DIFF_MODE: DiffMode = 'split'
export const DEFAULT_DIFF_WRAP = false

/** Storage keys; namespaced so they cannot collide with another plugin's. */
const MODE_KEY = 'dsh-plus-git-diff-mode'
const WRAP_KEY = 'dsh-plus-git-diff-wrap'

/** The remembered choices. */
export interface DiffPreferences {
  readonly mode: DiffMode
  readonly wrap: boolean
}

/**
 * Read one stored value.
 *
 * @param key - the storage key.
 * @returns the value, or `null` when unset or storage is unavailable.
 */
function read(key: string): string | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(key)
  } catch {
    return null
  }
}

/**
 * Write one stored value, ignoring a browser that refuses to store.
 * @param key - the storage key.
 * @param value - the value to store.
 */
function write(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, value)
  } catch {
    // Private mode or a full quota: the choice simply does not persist.
  }
}

/**
 * Normalize a stored mode.
 * @param raw - the stored value.
 * @returns the mode it names, or the default.
 */
export function diffModeOf(raw: string | null): DiffMode {
  return raw === 'unified' ? 'unified' : DEFAULT_DIFF_MODE
}

/**
 * Normalize a stored wrap flag.
 * @param raw - the stored value.
 * @returns whether wrapping was on.
 */
export function diffWrapOf(raw: string | null): boolean {
  return raw === 'true'
}

/** The current choices, read once and then updated in place. */
let current: DiffPreferences = {
  mode: diffModeOf(read(MODE_KEY)),
  wrap: diffWrapOf(read(WRAP_KEY)),
}

/** Listeners for every mounted control and comparison. */
const listeners = new Set<() => void>()

/** @returns the current choices. */
function snapshot(): DiffPreferences {
  return current
}

/**
 * Subscribe one listener.
 * @param listener - called after each change.
 * @returns unsubscribe.
 */
function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/**
 * Replace the choices and broadcast.
 * @param patch - the fields to change.
 */
function setPreferences(patch: Partial<DiffPreferences>): void {
  const next = { ...current, ...patch }
  if (next.mode === current.mode && next.wrap === current.wrap) return
  current = next
  write(MODE_KEY, next.mode)
  write(WRAP_KEY, String(next.wrap))
  for (const listener of [...listeners]) listener()
}

/** The writes and reads a control needs. */
export interface DiffPreferencesHandle extends DiffPreferences {
  selectMode(mode: DiffMode): void
  toggleWrap(): void
}

/**
 * Bind a component to the shared choices.
 *
 * @returns the current choices and the two writes.
 */
export function useDiffPreferences(): DiffPreferencesHandle {
  const value = useSyncExternalStore(subscribe, snapshot, snapshot)
  return {
    mode: value.mode,
    wrap: value.wrap,
    selectMode: mode => { setPreferences({ mode }) },
    // Toggle off the module variable so two quick clicks both take effect.
    toggleWrap: () => { setPreferences({ wrap: !current.wrap }) },
  }
}
