/**
 * Loading the Mermaid runtime on demand.
 *
 * The platform's client module system gives a plugin one way to ship a large
 * dependency without paying for it at startup: a package-local chunk fetched by
 * `require.async`. The platform supplies that `require` to the bundle factory
 * (see `scripts/build.mjs`), so it is declared here rather than imported — it
 * is not a module.
 *
 * The specifier must be a relative `./client.<name>.js` with no subdirectories:
 * the loader validates that shape and reads the file from this package's own
 * served directory.
 */

/** The platform-injected `require`, narrowed to the one operation used here. */
interface AsyncRequire {
  /**
   * Fetch and materialize one package-local chunk.
   *
   * @param specifier - a relative `./client.<name>.js` path.
   * @returns the chunk's exports.
   */
  async(specifier: string): Promise<unknown>
}

declare const require: AsyncRequire

/** The chunk's shape, mirroring `runtime.ts`. */
interface MermaidRuntime {
  default: unknown
  render(source: string, options: unknown): Promise<{ svg: string; bindFunctions?: (el: Element) => void }>
  parse(source: string, onReject?: (reason: string) => void): Promise<boolean>
}

/** The chunk's file name, also asserted by the build. */
export const RUNTIME_CHUNK = './client.mermaid.js'

let pending: Promise<MermaidRuntime> | undefined

/**
 * Resolve the Mermaid runtime, fetching the chunk once.
 *
 * A failed load clears the cache so a later attempt can retry; a successful one
 * is kept for the page's lifetime.
 *
 * @returns the runtime module.
 */
export function loadRuntime(): Promise<MermaidRuntime> {
  pending ??= require
    .async(RUNTIME_CHUNK)
    .then((loaded) => loaded as MermaidRuntime)
    .catch((error: unknown) => {
      pending = undefined
      throw error
    })
  return pending
}