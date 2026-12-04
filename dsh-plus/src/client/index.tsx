/*
 * The browser half of `dsh-plus`: one bundle assembling the relay settings
 * section (remote module) and the conversation-area Markdown enhancement
 * (markdown-ext module).
 *
 * A package declares exactly one `./client` export, so the published plugin has
 * exactly this one browser entry. The modules' `./client` subpaths are only
 * bundling seams (see docs/05-工程约定.md §3), never mounted by DSH on their own.
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { applyMarkdownExtClient } from '@dsh-plus/markdown-ext/client'
import { applyRemoteClient } from '@dsh-plus/remote/client'

/**
 * Services the browser half needs.
 *
 * `slots` carries the settings section the remote module registers; `locale` is
 * the copy the Markdown enhancement binds to. `sidebarRight` and
 * `sidebarRightTabs` were here for the Git panel and are gone with it: nothing
 * opens or declares a tab any more.
 */
export const inject = ['slots', 'locale']

/**
 * Browser plugin body: mount the modules' browser halves.
 *
 * @param ctx - client root context carrying the slot registry and copy.
 */
export function apply(ctx: ClientContext): void {
  applyRemoteClient(ctx)
  applyMarkdownExtClient(ctx)
}
