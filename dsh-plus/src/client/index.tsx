/*
 * The browser half of `dsh-plus`: one bundle assembling the relay settings
 * section (remote module) and the Git panel/diff tabs (git-diff module).
 *
 * A package declares exactly one `./client` export, so the published plugin has
 * exactly this one browser entry. The modules' `./client` subpaths are only
 * bundling seams (see docs/05-工程约定.md §3), never mounted by DSH on their own.
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { applyGitClient } from '@dsh-plus/git-diff/client'
import { applyRemoteClient } from '@dsh-plus/remote/client'

/**
 * Services the browser half needs.
 *
 * `sidebarRight` is the navigation service — it opens a tab at an address —
 * and is a different service from `sidebarRightTabs`, the type *registry*.
 */
export const inject = ['slots', 'locale', 'sidebarRight', 'sidebarRightTabs']

/**
 * Browser plugin body: mount both modules' browser halves.
 *
 * @param ctx - client root context carrying the slot registry, copy, and the tab registry.
 */
export function apply(ctx: ClientContext): void {
  applyRemoteClient(ctx)
  applyGitClient(ctx)
}
