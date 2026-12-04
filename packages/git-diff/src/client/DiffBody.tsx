/*
 * One file's comparison, drawn the way DSH draws its own.
 *
 * DSH renders comparisons in `ui-deliverables` (`FileDiff`): line numbers on both
 * sides, a split/unified choice, a wrap toggle, syntax highlighting through the
 * platform's highlighter, and one fixed 22px row per line so the two columns of a
 * split view stay aligned. That component is internal to its package and is not
 * part of the frozen platform module table, so it cannot be imported — this is the
 * same layout, carried over deliberately, so a reader meets one diff surface in
 * the product rather than a plugin that looks almost like it.
 *
 * What is deliberately the same:
 *
 *   - geometry: 3.5em number gutters, a 1.2em sign column, 22px rows, the 8px
 *     hunk gap, `--dsw-font-markdown-code-block`, 16px text padding;
 *   - colour: `--dsw-alias-file-diff-{added,deleted}-{bg,gutter,marker}`, with the
 *     marker also drawn as a 3px inset bar on the first number cell;
 *   - the split panes scroll **together** on both axes, so one side's long line
 *     never runs under the other and the sides stay on the same rows.
 *
 * The hunks keep their ` `/`+`/`-` markers in the payload; numbering, pairing, and
 * highlighting all derive from them, so a hunk arranges itself here rather than
 * being pre-chewed by the Host.
 */

import { useMemo, useRef } from 'react'
import type { ReactNode, UIEvent } from 'react'
import { languageForPath, useCodeHighlighter } from '@deepseek-ai/dsh-client-ui-primitives'
import type { CodeHighlighter, HighlightSpan } from '@deepseek-ai/dsh-client-ui-primitives'
import type { GitDiffHunk } from './payload.js'

/** Maximum rendered lines per comparison. */
export const MAX_RENDERED_LINES = 5000

/** One drawn line of a hunk with its number on each side. */
export interface DiffRow {
  readonly kind: 'add' | 'del' | 'context'
  readonly old: number | undefined
  readonly new: number | undefined
  readonly text: string
}

/** One side-by-side row: the old side, the new side, or both. */
export interface SplitRow {
  readonly left?: { readonly no: number; readonly text: string; readonly kind: 'del' | 'context' }
  readonly right?: { readonly no: number; readonly text: string; readonly kind: 'add' | 'context' }
}

/** Highlighted runs for one hunk, keyed by the line number on each side. */
interface HunkHighlights {
  readonly old: ReadonlyMap<number, readonly HighlightSpan[]> | undefined
  readonly new: ReadonlyMap<number, readonly HighlightSpan[]> | undefined
}

/**
 * Number a hunk's lines: context counts on both sides, a deletion on the old
 * side, an addition on the new side.
 * @param hunk - a served hunk.
 * @returns the rows in order.
 */
export function hunkRows(hunk: GitDiffHunk): DiffRow[] {
  let oldNo = hunk.oldStart
  let newNo = hunk.newStart
  return hunk.lines.map(line => {
    const text = line.slice(1)
    switch (line[0]) {
      case '+': return { kind: 'add' as const, old: undefined, new: newNo++, text }
      case '-': return { kind: 'del' as const, old: oldNo++, new: undefined, text }
      default: return { kind: 'context' as const, old: oldNo++, new: newNo++, text }
    }
  })
}

/**
 * Pair a hunk's lines for the side-by-side view: each run of deletions is aligned
 * with the run of additions after it, row by row, and context sits on both sides.
 * @param hunk - a served hunk.
 * @returns the rows in order.
 */
export function splitRows(hunk: GitDiffHunk): SplitRow[] {
  const rows: SplitRow[] = []
  let dels: NonNullable<SplitRow['left']>[] = []
  let adds: NonNullable<SplitRow['right']>[] = []
  const flush = (): void => {
    for (let at = 0; at < Math.max(dels.length, adds.length); at += 1) {
      const left = dels[at]
      const right = adds[at]
      rows.push({ ...(left === undefined ? {} : { left }), ...(right === undefined ? {} : { right }) })
    }
    dels = []
    adds = []
  }
  for (const row of hunkRows(hunk)) {
    if (row.kind === 'del') dels.push({ no: row.old as number, text: row.text, kind: 'del' })
    else if (row.kind === 'add') adds.push({ no: row.new as number, text: row.text, kind: 'add' })
    else {
      flush()
      rows.push({
        left: { no: row.old as number, text: row.text, kind: 'context' },
        right: { no: row.new as number, text: row.text, kind: 'context' },
      })
    }
  }
  flush()
  return rows
}

/**
 * The hunks to draw, cut at {@link MAX_RENDERED_LINES} lines in total.
 * @param hunks - served hunks.
 * @returns the hunks with the last one shortened as needed, and whether anything was cut.
 */
export function renderedHunks(hunks: readonly GitDiffHunk[]): { hunks: GitDiffHunk[]; truncated: boolean } {
  let budget = MAX_RENDERED_LINES
  const kept: GitDiffHunk[] = []
  for (const hunk of hunks) {
    if (budget === 0) return { hunks: kept, truncated: true }
    kept.push(hunk.lines.length <= budget ? hunk : { ...hunk, lines: hunk.lines.slice(0, budget) })
    budget -= Math.min(budget, hunk.lines.length)
  }
  return { hunks: kept, truncated: hunks.some((hunk, at) => kept[at] !== hunk) }
}

/**
 * Highlight one side of a hunk.
 *
 * The highlighter is fed the side's own lines joined into one source, because a
 * grammar needs the surrounding syntax to read a fragment correctly — a line of JS
 * highlighted alone loses its block context. Line numbers key the result, which is
 * what lets each row find its own runs on the right side.
 *
 * @param rows - the hunk's numbered rows.
 * @param side - which number column to take.
 * @param highlighter - the platform highlighter for this file's language.
 * @returns spans by line number, or `undefined` when the highlighter declined.
 */
function highlightedSide(
  rows: readonly DiffRow[],
  side: 'old' | 'new',
  highlighter: CodeHighlighter,
): ReadonlyMap<number, readonly HighlightSpan[]> | undefined {
  const source = rows.flatMap(row => {
    const no = row[side]
    return no === undefined ? [] : [{ no, text: row.text }]
  })
  if (source.length === 0) return new Map()
  const highlighted = highlighter(source.map(line => line.text).join('\n'))
  if (highlighted === undefined) return undefined
  return new Map(source.map((line, index) => [line.no, highlighted[index] ?? []]))
}

/** Highlight both sides of one hunk. */
function hunkHighlights(hunk: GitDiffHunk, highlighter: CodeHighlighter): HunkHighlights {
  const rows = hunkRows(hunk)
  return { old: highlightedSide(rows, 'old', highlighter), new: highlightedSide(rows, 'new', highlighter) }
}

/** One line's text, drawn as highlighted runs when there are any. */
function DiffText({ text, spans }: { readonly text: string; readonly spans: readonly HighlightSpan[] | undefined }) {
  return (
    <span className="dpg-diffText" data-diff-code={spans === undefined ? undefined : ''}>
      {spans === undefined
        ? text
        : spans.map((span, index) => <span key={index} style={span.style}>{span.text}</span>)}
    </span>
  )
}

/** The kind a paired row carries: a deletion or addition on either side, else context. */
function splitRowKind(row: SplitRow): DiffRow['kind'] {
  if (row.left?.kind === 'del') return 'del'
  if (row.right?.kind === 'add') return 'add'
  return 'context'
}

/** The `@@ … @@` line above a hunk, as git printed the coordinates. */
function hunkHeader(hunk: GitDiffHunk): string {
  return '@@ -' + String(hunk.oldStart) + ',' + String(hunk.oldLines)
    + ' +' + String(hunk.newStart) + ',' + String(hunk.newLines) + ' @@'
}

/*
 * The side-by-side view without wrapping: two columns that clip their long lines
 * and scroll together on both axes, so a long line on one side never runs under
 * the other and both sides stay on the same rows. Every line is one fixed-height
 * row, which is what keeps the sides aligned.
 */
function SplitColumns({ hunks, highlights }: {
  readonly hunks: readonly GitDiffHunk[];
  readonly highlights: readonly HunkHighlights[];
}): ReactNode {
  const paired = useMemo(
    () => hunks.map(hunk => ({ header: hunkHeader(hunk), rows: splitRows(hunk) })),
    [hunks],
  )
  const columns = useRef<Record<'left' | 'right', HTMLDivElement | null>>({ left: null, right: null })
  const offsets = useRef({
    left: { scrollLeft: 0, scrollTop: 0 },
    right: { scrollLeft: 0, scrollTop: 0 },
  })
  const follow = (side: 'left' | 'right') => (event: UIEvent<HTMLDivElement>): void => {
    const peer = side === 'left' ? 'right' : 'left'
    const other = columns.current[peer]
    if (other === null) return
    for (const axis of ['scrollLeft', 'scrollTop'] as const) {
      const value = event.currentTarget[axis]
      if (offsets.current[side][axis] === value) continue
      offsets.current[side][axis] = value
      other[axis] = value
      // Record the browser-clamped offset so its own scroll event cannot pull
      // this column back.
      offsets.current[peer][axis] = other[axis]
    }
  }
  return (
    <div className="dpg-diffColumns">
      {(['left', 'right'] as const).map(side => (
        <div
          key={side}
          className="dpg-diffColumn"
          data-diff-side={side}
          ref={element => { columns.current[side] = element }}
          onScroll={follow(side)}
        >
          {paired.map((hunk, position) => (
            <section key={position} className="dpg-diffHunk">
              <div className="dpg-diffHunkHeader" data-diff-hunk-header>{hunk.header}</div>
              {hunk.rows.map((row, at) => {
                const cell = row[side]
                const spans = cell === undefined
                  ? undefined
                  : highlights[position]?.[side === 'left' ? 'old' : 'new']?.get(cell.no)
                return (
                  <div
                    key={at}
                    className={'dpg-diffSideLine ' + (cell === undefined ? 'dpg-diffEmpty' : 'dpg-diff-' + cell.kind)}
                    data-diff-line={splitRowKind(row)}
                  >
                    <span className="dpg-diffNumber">{cell?.no ?? ''}</span>
                    <DiffText text={cell?.text ?? ''} spans={spans} />
                  </div>
                )
              })}
            </section>
          ))}
        </div>
      ))}
    </div>
  )
}

/**
 * The hunks of one comparison, unified or side by side.
 *
 * @param props - the hunks, the file's path, and the two layout choices.
 * @returns the comparison body.
 */
export function DiffBody({ hunks, path, split, wrap }: {
  readonly hunks: readonly GitDiffHunk[];
  readonly path: string;
  readonly split: boolean;
  readonly wrap: boolean;
}): ReactNode {
  const cut = useMemo(() => renderedHunks(hunks), [hunks])
  const highlighter = useCodeHighlighter(languageForPath(path))
  const highlights = useMemo(
    () => cut.hunks.map(hunk => hunkHighlights(hunk, highlighter)),
    [cut.hunks, highlighter],
  )
  return (
    <div
      className="dpg-diffBody"
      data-review-view={split ? 'split' : 'unified'}
      data-review-wrap={wrap || undefined}
    >
      {cut.truncated && (
        <p className="dpg-diffNote" data-diff-truncated>
          {String(cut.hunks.length) + ' / ' + String(hunks.length)}
        </p>
      )}
      {split && !wrap
        ? <SplitColumns hunks={cut.hunks} highlights={highlights} />
        : cut.hunks.map((hunk, position) => {
          const highlighted = highlights[position]
          return (
            <section key={position} className="dpg-diffHunk">
              <div className="dpg-diffHunkHeader" data-diff-hunk-header>{hunkHeader(hunk)}</div>
              {split
                ? splitRows(hunk).map((row, at) => (
                  <div key={at} className="dpg-diffSplitLine" data-diff-line={splitRowKind(row)}>
                    <span className={'dpg-diffCell ' + (row.left === undefined ? 'dpg-diffEmpty' : 'dpg-diff-' + row.left.kind)}>
                      <span className="dpg-diffNumber">{row.left?.no ?? ''}</span>
                      <DiffText
                        text={row.left?.text ?? ''}
                        spans={row.left === undefined ? undefined : highlighted?.old?.get(row.left.no)}
                      />
                    </span>
                    <span className={'dpg-diffCell ' + (row.right === undefined ? 'dpg-diffEmpty' : 'dpg-diff-' + row.right.kind)}>
                      <span className="dpg-diffNumber">{row.right?.no ?? ''}</span>
                      <DiffText
                        text={row.right?.text ?? ''}
                        spans={row.right === undefined ? undefined : highlighted?.new?.get(row.right.no)}
                      />
                    </span>
                  </div>
                ))
                : hunkRows(hunk).map((row, at) => (
                  <div key={at} className={'dpg-diffLine dpg-diff-' + row.kind} data-diff-line={row.kind}>
                    <span className="dpg-diffNumber">{row.old ?? ''}</span>
                    <span className="dpg-diffNumber">{row.new ?? ''}</span>
                    <span className="dpg-diffSign">{row.kind === 'add' ? '+' : row.kind === 'del' ? '-' : ' '}</span>
                    <DiffText
                      text={row.text}
                      spans={row.kind === 'add'
                        ? highlighted?.new?.get(row.new as number)
                        : highlighted?.old?.get(row.old as number)}
                    />
                  </div>
                ))}
            </section>
          )
        })}
    </div>
  )
}
