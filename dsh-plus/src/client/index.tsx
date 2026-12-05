/*
 * The browser half of `dsh-plus`: one bundle assembling the relay launcher
 * (remote module), the Git workbench (git-diff module) and the conversation-area
 * Markdown enhancement (markdown-ext module).
 *
 * A package declares exactly one `./client` export, so the published plugin has
 * exactly this one browser entry. The modules' `./client` subpaths are only
 * bundling seams (see docs/05-工程约定.md §3), never mounted by DSH on their own.
 *
 * The Git workbench's comparison component is not in this bundle: it is a
 * package-local chunk (`client.diff.js`) fetched the first time a comparison is
 * opened. This bundle only carries the tree, the reads, and the loader.
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { applyGitClient } from '@dsh-plus/git-diff/client'
import { applyMarkdownExtClient } from '@dsh-plus/markdown-ext/client'
import { applyRemoteClient } from '@dsh-plus/remote/client'

/**
 * Services the browser half needs.
 *
 * `slots` carries the sidebar footer seat the remote module registers into and
 * the right-column seats the Git module registers into; `locale` is the copy
 * every module binds to; `sidebarRight` is the navigation service a tree row
 * calls to open a comparison, and `sidebarRightTabs` is the type registry those
 * two page types register in.
 *
 * The packages themselves declare the slot *type* edges in the manifest
 * (`dsh.client.inject`), not here: a slot is declared by the packaged sidebar,
 * so the bundle has to wait for that row's factory before it can register.
 */
export const inject = ['slots', 'locale', 'sidebarRight', 'sidebarRightTabs']

/**
 * Browser plugin body: mount the modules' browser halves.
 *
 * @param ctx - client root context carrying the slot registry and copy.
 */
export function apply(ctx: ClientContext): void {
  applyRemoteClient(ctx)
  applyGitClient(ctx)
  applyMarkdownExtClient(ctx)
}
