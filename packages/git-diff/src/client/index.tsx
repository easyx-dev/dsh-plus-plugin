/*
 * The browser half of the dsh-plus git-diff module: the Git change tree, the
 * history view, and the comparison tab a click opens.
 *
 * This is a module entry, not a DSH client export. The published package's one
 * and only `./client` is `dsh-plus/src/client/index.tsx`, which calls this module's
 * `applyGitClient` while esbuild bundles everything into one artifact.
 *
 * ## Two page types, not one
 *
 * `git` is the browsing surface: it claims no address and appears in the
 * column's guide. `git-diff` claims `dsh-resource://git-diff/**` and is what a
 * click in the tree opens. Splitting them is what makes a comparison a *tab* —
 * with its own chip, its own placement, and its own lifetime — instead of a
 * pane competing with the tree for one narrow column. It is also why opening
 * the same file twice reveals the existing tab: the address is the identity.
 *
 * Stage one registers what each type *is* (kind, chip title, guide entry); stage
 * two registers what it *draws*, keyed by the same id. Both go through
 * `ctx.slots.inject`, because neither seat exists until the sidebar that owns
 * it has mounted.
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
import { DiffTab } from './DiffTab.js'
import { diffAddress, diffTitle, parseDiffAddress } from './diffAddress.js'
import type { DiffTarget } from './diffAddress.js'
import { GitStore } from './store.js'
import { installStyles } from './styles.js'
import { en as gitEn, zh as gitZh } from './locales.js'

/** The change tree's tab kind. */
const GIT_KIND = 'git'

/** The comparison tab's kind, and the resource type its addresses name. */
const DIFF_KIND = 'git-diff'

/** The change tree's identity in the tab system, and the key its body registers under. */
const GIT_ID = 'dsh-plus/git-diff'

/** The comparison tab's identity in the tab system. */
const DIFF_ID = 'dsh-plus/git-diff/diff'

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
 * The comparison's registry definition.
 *
 * It claims `dsh-resource://git-diff/**` at the `builtin` band: those addresses
 * are minted by this module alone, so no other type can meaningfully compete
 * for them. `multiple` is left off — one file, one tab, which is the point of
 * carrying the whole identity in the address.
 *
 * @returns the definition to register.
 */
function diffDefinition(): SidebarRightTabDefinition {
  return {
    id: DIFF_ID,
    kind: DIFF_KIND,
    patterns: ['dsh-resource://git-diff/**'],
    priority: 'builtin',
    canOpen: address => parseDiffAddress(address) !== undefined,
    title: diffTitle,
  }
}

/**
 * Register dictionaries, the injected stylesheet, and the two page types.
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
  ctx.effect(() => ctx.sidebarRightTabs.register(diffDefinition()), 'dsh-plus/git-diff: diff tab type')

  ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register(
    {
      name: 'sidebar.right.pane.tab',
      key: GIT_ID,
      locale: GIT_NS,
      inject: (sessionId: SessionId) => ({
        store: storeFor(sessionId),
        // A click in the tree opens a comparison as its own tab in this
        // session's column; the address carries everything the tab needs.
        // Submodules are not addressed here: they open in place, inside this
        // tree, so the panel never navigates away from what the reader is reading.
        openDiff: (target: DiffTarget) => { ctx.sidebarRight.openResource(diffAddress(sessionId, target)) },
      }),
    },
    GitBody,
  ))
  ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register(
    { name: 'sidebar.right.pane.tab.title', key: GIT_ID },
    GitTitle,
  ))

  // The comparison body. It reads its own address, so no injected state is
  // needed beyond the tab runtime itself.
  ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register(
    { name: 'sidebar.right.pane.tab', key: DIFF_ID, locale: GIT_NS },
    DiffTab,
  ))
}
