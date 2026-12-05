/**
 * Folding a changed-path list into the tree the panel draws.
 *
 * The same shape the workspace file tree uses — directories first, then names —
 * because the two trees sit in the same column and a reader moving between them
 * should not have to relearn the order.
 *
 * Single-child directories are deliberately **not** collapsed into `a/b/c`.
 * A change set is small, and flattening it buys a shorter list at the cost of
 * hiding where the files actually live.
 */

import type { GitFileChange } from './payload.js'

/** One node of a changed-path tree. */
export interface ChangeNode<T> {
  /** The segment drawn at this level; the root's is empty. */
  readonly name: string
  /** Repository-relative prefix; a file node carries the file's own path. */
  readonly path: string
  readonly children: ChangeNode<T>[]
  /** Present only on file nodes. */
  readonly file: T | undefined
}

/** Directories before files, then by name — matching the file tree beside this one. */
const byKindThenName = <T>(a: ChangeNode<T>, b: ChangeNode<T>): number => {
  const aDirectory = a.file === undefined
  const bDirectory = b.file === undefined
  if (aDirectory !== bDirectory) return aDirectory ? -1 : 1
  return a.name.localeCompare(b.name)
}

/**
 * Fold a changed-path list into a tree.
 *
 * @param files - entries carrying repository-relative paths.
 * @returns the root node; its children are the top level.
 */
export function buildTree<T extends { path: string }>(files: readonly T[]): ChangeNode<T> {
  const root: ChangeNode<T> = { name: '', path: '', children: [], file: undefined }

  for (const file of files) {
    const segments = file.path.split('/').filter(segment => segment !== '')
    let node = root
    segments.forEach((segment, index) => {
      const path = segments.slice(0, index + 1).join('/')
      let child = node.children.find(item => item.name === segment)
      if (child === undefined) {
        child = { name: segment, path, children: [], file: undefined }
        node.children.push(child)
      }
      // The last segment normally belongs to a file. The one exception is a
      // submodule: its pointer row and the files folded in from inside it share
      // the same path, so the node keeps both — it is drawn as a directory and
      // its own pointer row is listed first (as ucode does).
      if (index === segments.length - 1) (child as { file: T | undefined }).file = file
      node = child
    })
  }

  const sort = (node: ChangeNode<T>): void => {
    node.children.sort(byKindThenName)
    for (const child of node.children) sort(child)
  }
  sort(root)
  return root
}

/**
 * Count the files under one node.
 * @param node - a directory node.
 * @returns the number of file nodes beneath it.
 */
export function countFiles<T>(node: ChangeNode<T>): number {
  // A submodule node is both a change of its own (the pointer) and a directory
  // of changes inside it; both count.
  const self = node.file === undefined ? 0 : 1
  return node.children.reduce((total, child) => total + countFiles(child), self)
}

/**
 * Total added and deleted lines across a change list.
 * @param files - entries carrying line counts.
 * @returns the sums, treating an unreported count as zero.
 */
export function totalsOf(files: readonly GitFileChange[]): { additions: number; deletions: number } {
  return files.reduce(
    (sum, file) => ({
      additions: sum.additions + (file.additions ?? 0),
      deletions: sum.deletions + (file.deletions ?? 0),
    }),
    { additions: 0, deletions: 0 },
  )
}

/**
 * The distinct status letters a node's subtree carries, in the order a row
 * should show them.
 *
 * Used by directory rows (and by a submodule, which is a directory whose own
 * pointer row is its first child): the row says what is inside it rather than
 * pretending to be one of them.
 *
 * @param node - the node to summarise.
 * @returns the letters present under it, de-duplicated and ordered.
 */
export function marksOf<T>(node: ChangeNode<T>, markOf: (file: T) => string): readonly string[] {
  // Ignored entries ('!') never reach here: the Host drops them while parsing,
  // so they are not in this order either.
  const order = ['U', 'A', 'M', 'D', 'R', 'C', 'T']
  const seen = new Set<string>()
  const collect = (current: ChangeNode<T>): void => {
    if (current.file !== undefined) seen.add(markOf(current.file))
    for (const child of current.children) collect(child)
  }
  collect(node)
  return order.filter(letter => seen.has(letter))
}

/** The single letter a row shows for each status. */
export const STATUS_LETTER: Readonly<Record<GitFileChange['status'], string>> = {
  modified: 'M',
  added: 'A',
  deleted: 'D',
  renamed: 'R',
  copied: 'C',
  typeChanged: 'T',
  conflicted: 'U',
}
