/*
 * The browser half of `dsh-plus`: one bundle assembling the relay launcher
 * (remote module) and the conversation-area Markdown enhancement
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
 * `slots` carries the sidebar footer seat the remote module registers into;
 * `locale` is the copy both modules bind to. The remote module itself declares
 * the sidebar slot's type edge in the package manifest (`dsh.client.inject`),
 * not here: the slot is declared by ui-sidebar, so the bundle must wait for that
 * row's factory to arrive before it materializes.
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
