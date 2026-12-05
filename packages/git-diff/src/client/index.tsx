/*
 * The browser half of the dsh-plus git-diff module: the workbench, one pane of
 * list and one pane of comparison inside the right Sidebar.
 *
 * This is a module entry, not a DSH client export. The published package's one
 * and only `./client` is `dsh-plus/src/client/index.tsx`, which calls this
 * module's `applyGitClient` while esbuild bundles everything into one artifact.
 *
 * ## One page, two panes
 *
 * The panel is ucode's workbench shape: a list on the left (the change tree, or
 * the commit log) and the comparison of the row the reader picked on the right.
 * DSH's right Sidebar only gives a tab one column, so the two panes share it and
 * a draggable divider between them gives the comparison whatever the reader
 * wants. A comparison is therefore *not* a tab type of its own — it is the
 * detail of a selected row, and clicking a row must not move the reader out of
 * the list they are reading.
 *
 * This is why the module registers a single page type: no address, no resource
 * patterns, no second chip in the strip.
 *
 * The tree's store is per Session and owned by this module: a Session's
 * repository is a property of the Session, not of one tab, so two Git tabs in
 * the same session share one loaded state.
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SidebarRightTabDefinition } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { GitArtworkBranch } from './GitArtwork.js'
import { GitBody } from './GitBody.js'
import { GitTitle } from './GitTitle.js'
import { GitStore } from './store.js'
import { installStyles } from './styles.js'
import { en as gitEn, zh as gitZh } from './locales.js'

/** The change tree's tab kind. */
const GIT_KIND = 'git'

/** The change tree's identity in the tab system, and the key its body registers under. */
const GIT_ID = 'dsh-plus/git-diff'

/** The copy namespace this module registers. */
const GIT_NS = 'dshGit'

/**
 * The change tree's registry definition.
 *
 * A page type: no `patterns`, so it claims no address and is opened by kind from
 * the column's guide. `priority: 'extension'` is the default band and is stated
 * so a reader sees it is deliberate — nothing shipped should try to replace it.
 *
 * @param t - namespace-bound translate, read fresh on every title call.
 * @returns the definition to register.
 */
function gitDefinition(t: TranslateNS<'dshGit'>): SidebarRightTabDefinition {
  return {
    id: GIT_ID,
    kind: GIT_KIND,
    priority: 'extension',
    title: () => t('tab.title'),
    guide: [{
      id: 'git',
      order: 30,
      title: () => t('guide.title'),
      description: () => t('guide.description'),
      icon: GitArtworkBranch,
    }],
  }
}

/**
 * Register the dictionary, the injected stylesheet, and the page type.
 *
 * @param ctx - client root context carrying the slot registry, copy, and the tab registry.
 */
export function applyGitClient(ctx: ClientContext): void {
  const t = ctx.locale.bind(GIT_NS)

  ctx.effect(() => ctx.locale.register(GIT_NS, { zh: gitZh, en: gitEn }), 'dsh-plus/git-diff: dictionaries')
  ctx.effect(() => installStyles(), 'dsh-plus/git-diff: stylesheet')

  // One tree store per Session, minted on first use and kept for the page's
  // life: a tab reopening should show the repository it last read, and a second
  // tab of this kind should share it rather than issue the same reads again.
  const stores = new Map<SessionId, GitStore>()
  const storeFor = (sessionId: SessionId): GitStore => {
    const existing = stores.get(sessionId)
    if (existing !== undefined) return existing
    const store = new GitStore()
    stores.set(sessionId, store)
    return store
  }

  ctx.effect(() => ctx.sidebarRightTabs.register(gitDefinition(t)), 'dsh-plus/git-diff: tab type')

  ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register(
    {
      name: 'sidebar.right.pane.tab',
      key: GIT_ID,
      locale: GIT_NS,
      inject: (sessionId: SessionId) => ({ store: storeFor(sessionId) }),
    },
    GitBody,
  ))
  ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register(
    { name: 'sidebar.right.pane.tab.title', key: GIT_ID },
    GitTitle,
  ))
}
