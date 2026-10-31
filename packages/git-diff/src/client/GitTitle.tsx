/**
 * The panel tab's chip: the same artwork the guide entry draws, then the label.
 *
 * Registered under `sidebar.right.pane.tab.title`; without it the chip would show
 * the bare label captured when the tab opened. Sharing the guide's artwork is
 * deliberate — the entry a reader picks in the guide and the tab it opens should
 * be recognisably the same thing.
 */

import type { ReactNode } from 'react'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { GitArtworkBranch } from './GitArtwork.js'

/**
 * The title as the chip and a floating panel's header show it.
 * @param props - the tab information hook.
 * @returns the type's artwork followed by the tab's title text.
 */
export function GitTitle({ useTabInfo }: PropsRuntime<'sidebar.right.pane.tab.title'>): ReactNode {
  const { tab } = useTabInfo()
  return (
    <>
      <GitArtworkBranch size={16} />
      {tab.title}
    </>
  )
}
