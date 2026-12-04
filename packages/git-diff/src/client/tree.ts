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
      // A path cannot be both a directory and a file in one repository, so the
      // last segment always belongs to this file.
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
  if (node.file !== undefined) return 0
  return node.children.reduce((total, child) => total + (child.file === undefined ? countFiles(child) : 1), 0)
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
