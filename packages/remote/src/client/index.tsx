/*
 * The browser half of the dsh-plus remote module: the sidebar-foot Relay entry
 * and the configuration dialog it opens.
 *
 * This is a module entry, not a DSH client export. The published package's one
 * and only `./client` is `dsh-plus/src/client/index.tsx`, which calls this module's
 * `applyRemoteClient` while esbuild bundles everything into one artifact.
 *
 * ## Why the sidebar foot
 *
 * The relay is a machine-level switch ("is this DSH reachable from outside?"),
 * not a per-model preference, so it belongs in the sidebar foot rather than
 * behind a settings page. `sidebar.footer.action` is the platform's seat for
 * "actions beside Settings at the sidebar foot"; the entry is one icon, and
 * `styles.ts` folds the foot into a single row so it sits at the right edge of
 * the account row.
 *
 * Registration is declared through `ctx.slots.inject`: the seat only exists
 * once ui-sidebar mounts, so a plain `register` on an older platform would
 * throw at activation. Injection waits for the declaration instead.
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import { RelayLauncher } from './RelayLauncher.js'
import { en as settingsEn, zh as settingsZh } from './settings-locales.js'
import { installStyles } from './styles.js'

/** The copy namespace this module registers. */
const SETTINGS_NS = 'dshRemote'

/**
 * Register the relay launcher and its dialog.
 *
 * @param ctx - client root context carrying the slot registry and locale.
 */
export function applyRemoteClient(ctx: ClientContext): void {
  ctx.effect(
    () => ctx.locale.register(SETTINGS_NS, { zh: settingsZh, en: settingsEn }),
    'dsh-plus/remote: relay dictionaries',
  )

  ctx.effect(() => installStyles(), 'dsh-plus/remote: stylesheet')

  ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register(
    {
      name: 'sidebar.footer.action',
      id: 'dsh-plus-relay',
      locale: SETTINGS_NS,
    },
    RelayLauncher,
  ))
}
