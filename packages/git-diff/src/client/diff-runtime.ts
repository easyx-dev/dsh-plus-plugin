/**
 * Loading the comparison component on demand.
 *
 * The diff component and its parser are a large dependency that most sessions
 * never need, so they travel as a package-local chunk instead of entering the
 * startup bundle. The platform's client module system gives a plugin exactly one
 * way to do that: `require.async("./client.<name>.js")`, which fetches the chunk
 * from this package's own served directory and materializes it through the same
 * `__ModuleLoader__` envelope.
 *
 * The specifier must be a relative `./client.<name>.js` — the loader validates
 * that shape — and the file must declare itself with the matching `chunk` field;
 * `scripts/build.mjs` asserts both links, so a rename cannot drift silently.
 */

/** The platform-injected `require`, narrowed to the one operation used here. */
interface AsyncRequire {
  /**
   * Fetch and materialize one package-local chunk.
   * @param specifier - a relative `./client.<name>.js` path.
   * @returns the chunk's exports.
   */
  async(specifier: string): Promise<unknown>
}

declare const require: AsyncRequire

/** The chunk's own file name, also asserted by the build. */
export const DIFF_CHUNK = './client.diff.js'

/** The props the chunk's pane accepts. */
export interface DiffPaneProps {
  readonly fileName: string
  readonly oldContent: string
  readonly newContent: string
  readonly patch: string
  readonly split: boolean
  readonly wrap: boolean
  readonly fontSize: number
  readonly theme: 'light' | 'dark'
}

/** The chunk's shape. */
export interface DiffRuntime {
  /** The comparison component, created by the chunk's own React. */
  DiffPane: (props: DiffPaneProps) => unknown
}

let pending: Promise<DiffRuntime> | undefined

/**
 * Resolve the comparison runtime, fetching the chunk once.
 *
 * A failed load clears the cache so a later attempt can retry; a successful one
 * is kept for the page's lifetime (the loader caches it as well).
 *
 * @returns the runtime module.
 */
export function loadDiffRuntime(): Promise<DiffRuntime> {
  pending ??= require
    .async(DIFF_CHUNK)
    .then(loaded => loaded as DiffRuntime)
    .catch((error: unknown) => {
      pending = undefined
      throw error
    })
  return pending
}
