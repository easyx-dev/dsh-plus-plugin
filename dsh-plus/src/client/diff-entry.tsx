/*
 * The comparison chunk's entry: one file's diff, drawn by the same component
 * ucode's workbench uses (`@git-diff-view/react`).
 *
 * The component and its stylesheet are heavy (hosted code, parser, highlighter
 * scaffolding), so they ship as a package-local chunk fetched the first time a
 * comparison is opened — `require.async("./client.diff.js")` from
 * `packages/git-diff/src/client/diff-runtime.ts`. The chunk is self-contained:
 * React comes from the platform module table, everything else is inlined.
 *
 * ## Why the stylesheet is injected here
 *
 * A client bundle has no CSS loader. The build maps `.css` to `text`, so the
 * sheet arrives as a string and is put into one `<style>` element, de-duplicated
 * by id, exactly the way the Mermaid cards install theirs. The library draws
 * itself from `--diff-*` custom properties; `diff-theme.ts` maps those onto
 * DSH's semantic tokens so the comparison follows light/dark with no second
 * palette.
 *
 * ## Why the highlighter is DSH's own
 *
 * The library ships lowlight; ucode swaps it for its shiki engine and so do we
 * (`highlighter.ts`), which keeps a diff token and a conversation code token
 * coloured by one grammar and one set of `--shiki-*` variables.
 */

import diffCss from '@git-diff-view/react/styles/diff-view.css'
import { DiffModeEnum, DiffView } from '@git-diff-view/react'
import { useEffect, useMemo } from 'react'
import type { ReactNode } from 'react'
import { languageForPath, useCodeHighlighter } from '@deepseek-ai/dsh-client-ui-primitives'
import { createDiffHighlighter } from '@dsh-plus/git-diff/client/highlighter'
import { DIFF_STYLE_ELEMENT_ID, diffThemeCss } from '@dsh-plus/git-diff/client/diff-theme'

/** Layout choices one comparison is drawn with. */
export interface DiffPaneProps {
  /** Repository-relative path; the library derives the grammar from it. */
  fileName: string
  /** The whole old side, or empty for an addition. */
  oldContent: string
  /** The whole new side, or empty for a deletion. */
  newContent: string
  /** The unified patch document; empty when the two sides are identical. */
  patch: string
  /** Whether deletions and additions sit in two columns. */
  split: boolean
  /** Whether long lines wrap. */
  wrap: boolean
  /** Rendered font size in pixels; the library only accepts a number. */
  fontSize: number
  /** The palette in force. */
  theme: 'light' | 'dark'
}

/** Put the library sheet and the token mapping into the document once. */
function ensureStyles(): void {
  if (document.getElementById(DIFF_STYLE_ELEMENT_ID) !== null) return
  const tag = document.createElement('style')
  tag.id = DIFF_STYLE_ELEMENT_ID
  tag.textContent = diffCss + '\n' + diffThemeCss
  document.head.appendChild(tag)
}

/**
 * Draw one file's comparison.
 *
 * @param props - path, both sides, the patch, and the layout choices.
 * @returns the comparison surface.
 */
export function DiffPane({
  fileName,
  oldContent,
  newContent,
  patch,
  split,
  wrap,
  fontSize,
  theme,
}: DiffPaneProps): ReactNode {
  useEffect(() => { ensureStyles() }, [])
  const highlight = useCodeHighlighter(languageForPath(fileName))
  const highlighter = useMemo(() => createDiffHighlighter(highlight), [highlight])
  // The library re-parses whenever these change, so memoize on the values
  // rather than on the caller's object identity ("all changes" remounts often).
  const data = useMemo(
    () => ({
      oldFile: { fileName, content: oldContent },
      newFile: { fileName, content: newContent },
      // Each element is parsed as a complete diff: the whole comparison is one.
      hunks: [patch],
    }),
    [fileName, oldContent, newContent, patch],
  )
  return (
    <div className="dsh-git-diff-host" data-diff-file={fileName}>
      <DiffView
        data={data}
        diffViewMode={split ? DiffModeEnum.Split : DiffModeEnum.Unified}
        diffViewTheme={theme}
        diffViewWrap={wrap}
        diffViewFontSize={fontSize}
        registerHighlighter={highlighter}
        diffViewHighlight
      />
    </div>
  )
}

