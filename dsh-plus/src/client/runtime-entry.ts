/*
 * The Mermaid runtime chunk's entry point.
 *
 * The chunk is built separately from the client bootstrap so the three-megabyte
 * browser dependency is fetched only when a conversation actually contains a
 * diagram. Its only job is to expose the runtime under the module's own
 * interface; the wrapper and `chunk` envelope are applied by
 * `scripts/build.mjs`.
 *
 * Keep this file's dependency graph free of workspace modules that would pull
 * in the plugin's browser half — a chunk must stay self-contained.
 */
export { render, parse } from '@dsh-plus/markdown-ext/runtime'
