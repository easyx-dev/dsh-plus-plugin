/*
 * The browser half of the dsh-plus remote module: the Relay settings section.
 *
 * This is a module entry, not a DSH client export. The published package's one
 * and only `./client` is `dsh-plus/src/client/index.tsx`, which calls this module's
 * `applyRemoteClient` while esbuild bundles everything into one artifact.
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import { RelayPanel } from './SettingsPanel.js'
import { en as settingsEn, zh as settingsZh } from './settings-locales.js'

/** The copy namespace this module registers. */
const SETTINGS_NS = 'dshRemote'

/**
 * Register the relay settings section.
 *
 * @param ctx - client root context carrying the slot registry and locale.
 */
export function applyRemoteClient(ctx: ClientContext): void {
  ctx.effect(
    () => ctx.locale.register(SETTINGS_NS, { zh: settingsZh, en: settingsEn }),
    'dsh-plus/remote: relay dictionaries',
  )

  ctx.slots.inject('settings.section', () => ctx.slots.register(
    {
      name: 'settings.section',
      id: 'dsh-plus-relay',
      order: 60,
      label: () => ctx.locale.bind(SETTINGS_NS)('title'),
      locale: SETTINGS_NS,
    },
    RelayPanel,
  ))
}
