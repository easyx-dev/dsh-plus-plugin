/**
 * Discovering `.agents` command files on disk.
 *
 * Two roots contribute, in priority order:
 *
 *   1. the project root — `.git` walking upward from the session's working
 *      directory, matching how the harness's own skill discovery decides what
 *      "this project" means;
 *   2. the shared agent home (`DSH_AGENTS_HOME`, default `~/.agents`), so a
 *      command an operator wants everywhere does not have to be copied into
 *      every repository.
 *
 * Scan results are deliberately a *catalog* only: names, descriptions and file
 * paths. Bodies are read at invocation time, so editing a file's text never
 * requires re-registering anything.
 */

import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parseFrontmatter } from './frontmatter.js'
import { toCommandName, toDescription } from './naming.js'

/** How deep a source directory is walked for `.md` files. */
const MAX_DEPTH = 4

/** Names never descended into while scanning. */
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', 'build', '.git'])

/** One command file that became a registrable command. */
export interface ScannedCommand {
  /** Legal slash-command name. */
  readonly name: string
  /** Model-facing summary shown in the slash menu. */
  readonly description: string
  /** Argument hint; a frontmatter `hint` overrides the generic default. */
  readonly hint: string
  /** Absolute path of the command file; the body is read from here on each call. */
  readonly path: string
  /** Path relative to its source directory, used in diagnostics and the annotation. */
  readonly relativePath: string
  /** Human label for where this came from, e.g. `project · .agents/commands`. */
  readonly origin: string
}

/** One file that was found but not registered, with the reason. */
export interface SkippedCommand {
  /** Absolute path of the skipped file. */
  readonly path: string
  /** Why it is not a command, phrased for an operator. */
  readonly reason: string
}

/** A complete scan: what would be registered, and what was refused. */
export interface ScanResult {
  /** Registrable commands, name-sorted. */
  readonly commands: readonly ScannedCommand[]
  /** Refused files, for `/prompts` and the logs. */
  readonly skipped: readonly SkippedCommand[]
  /** Source directories that exist and were walked. */
  readonly directories: readonly string[]
}

/** One resolved scan location. */
interface ScanRoot {
  /** Absolute directory to walk. */
  readonly directory: string
  /** Label prefix used in `origin`. */
  readonly scope: 'project' | 'user'
}

/** An empty scan, shared so a projectless session allocates nothing. */
export const EMPTY_SCAN: ScanResult = Object.freeze({
  commands: Object.freeze([]),
  skipped: Object.freeze([]),
  directories: Object.freeze([]),
})

/**
 * Find the project root that owns a working directory.
 *
 * Walks upward to the first `.git` entry, which is the same boundary the
 * harness's skill discovery uses; without one the working directory is its own
 * root, so a repository-less folder can still carry `.agents`.
 *
 * @param cwd - absolute session working directory.
 * @returns the absolute project root.
 */
export async function resolveProjectRoot(cwd: string): Promise<string> {
  const start = resolve(cwd)
  let cursor = start
  for (;;) {
    if (await exists(join(cursor, '.git'))) return cursor
    const parent = resolve(cursor, '..')
    if (parent === cursor) return start
    cursor = parent
  }
}

/**
 * The shared agent home that holds user-level commands.
 *
 * @param configured - `DSH_AGENTS_HOME` when the deployment sets one.
 * @returns the absolute agents home.
 */
export function resolveAgentsHome(configured: string | undefined): string {
  if (configured !== undefined && configured.trim() !== '') return resolve(expandHome(configured.trim()))
  return join(homedir(), '.agents')
}

/**
 * Scan every configured source under both roots.
 *
 * A source may be relative (resolved against its root) or absolute; `~` is
 * expanded. A relative source that escapes its root is refused rather than
 * followed, and a missing directory is simply absent — a project without
 * `.agents` is the normal case, not an error.
 *
 * @param projectCwd - session working directory, or undefined when the session has none.
 * @param projectSources - sources resolved against the project root.
 * @param agentsHome - shared agent home.
 * @param userSources - sources resolved against the agents home.
 * @param maxBytes - upper bound for one command file.
 * @returns the catalog, name-sorted with project entries winning collisions.
 */
export async function scanCommandFiles(options: {
  readonly projectCwd: string | undefined
  readonly projectSources: readonly string[]
  readonly agentsHome: string
  readonly userSources: readonly string[]
  readonly maxBytes: number
}): Promise<ScanResult> {
  const roots: ScanRoot[] = []
  if (options.projectCwd !== undefined && options.projectCwd !== '') {
    const projectRoot = await resolveProjectRoot(options.projectCwd)
    for (const source of options.projectSources) {
      const directory = resolveSource(projectRoot, source)
      if (directory !== undefined) roots.push({ directory, scope: 'project' })
    }
  }
  for (const source of options.userSources) {
    const directory = resolveSource(options.agentsHome, source)
    if (directory !== undefined) roots.push({ directory, scope: 'user' })
  }

  const found = new Map<string, ScannedCommand>()
  const skipped: SkippedCommand[] = []
  const directories: string[] = []

  for (const root of roots) {
    const files = await listMarkdown(root.directory)
    if (files === undefined) continue
    directories.push(root.directory)
    for (const path of files) {
      const relativePath = relative(root.directory, path).split(sep).join('/')
      const origin = `${root.scope} · ${labelFor(root, path)}`
      const outcome = await inspect({ path, relativePath, origin, maxBytes: options.maxBytes })
      if ('reason' in outcome) {
        skipped.push({ path, reason: outcome.reason })
        continue
      }
      // Earlier roots win: a project command shadows a user-level one of the
      // same name, which is what an override is for.
      if (found.has(outcome.command.name)) {
        skipped.push({ path, reason: `name "${outcome.command.name}" is already taken by ${found.get(outcome.command.name)?.path ?? ''}` })
        continue
      }
      found.set(outcome.command.name, outcome.command)
    }
  }

  return {
    commands: Object.freeze([...found.values()].sort((left, right) => left.name < right.name ? -1 : 1)),
    skipped: Object.freeze(skipped),
    directories: Object.freeze(directories),
  }
}

/** A change-detection key for one scan: registrations plus refusals. */
export function scanSignature(scan: ScanResult): string {
  return [
    ...scan.commands.map(command => `${command.name}\u0000${command.description}\u0000${command.hint}\u0000${command.path}`),
    ...scan.skipped.map(entry => `!\u0000${entry.path}\u0000${entry.reason}`),
    ...scan.directories.map(directory => `+\u0000${directory}`),
  ].join('\u0001')
}

/**
 * Read one file's metadata and decide whether it can become a command.
 *
 * @param input - the file, its provenance, and the size bound.
 * @returns the command, or the reason the file is not one.
 */
async function inspect(input: {
  readonly path: string
  readonly relativePath: string
  readonly origin: string
  readonly maxBytes: number
}): Promise<{ readonly command: ScannedCommand } | { readonly reason: string }> {
  let size: number
  try {
    const info = await stat(input.path)
    if (!info.isFile()) return { reason: 'not a regular file' }
    size = info.size
  } catch {
    return { reason: 'cannot be read' }
  }
  if (size > input.maxBytes) {
    return { reason: `larger than ${String(input.maxBytes)} bytes` }
  }

  let raw: string
  try {
    raw = await readFile(input.path, 'utf8')
  } catch {
    return { reason: 'cannot be read' }
  }
  // A NUL byte means this is not text; reading it as UTF-8 would hand the model
  // replacement characters instead of a command.
  if (raw.includes('\u0000')) return { reason: 'not a UTF-8 text file' }

  const parsed = parseFrontmatter(raw)
  const name = toCommandName(input.relativePath, parsed.fields['name'])
  if (!name.ok) return { reason: name.reason }

  const described = parsed.fields['description'] ?? ''
  const fallback = `Project command ${input.relativePath}`
  const hint = (parsed.fields['hint'] ?? parsed.fields['argument-hint'] ?? '').trim()
  return {
    command: Object.freeze({
      name: name.name,
      description: toDescription(described, fallback),
      hint: hint === '' ? '[<arguments>]' : hint,
      path: input.path,
      relativePath: input.relativePath,
      origin: input.origin,
    }),
  }
}

/**
 * Resolve one configured source against its root.
 *
 * @param base - the root the source is relative to.
 * @param source - configured path, absolute or relative, with optional `~`.
 * @returns the absolute directory, or undefined when a relative source escapes its root.
 */
function resolveSource(base: string, source: string): string | undefined {
  const trimmed = source.trim()
  if (trimmed === '') return undefined
  if (isAbsolute(trimmed) || trimmed.startsWith('~')) return resolve(expandHome(trimmed))
  const candidate = resolve(base, trimmed)
  const escaped = relative(base, candidate)
  if (escaped === '..' || escaped.startsWith(`..${sep}`) || isAbsolute(escaped)) return undefined
  return candidate
}

/** The human-facing source label for one file. */
function labelFor(root: ScanRoot, path: string): string {
  const parent = relative(root.directory, path)
  const parts = parent.split(sep)
  const directory = parts.slice(0, -1).join('/')
  const base = basename(root.directory)
  return directory === '' ? base : `${base}/${directory}`
}

/**
 * List every `*.md` under one directory, deterministically ordered.
 *
 * @param directory - absolute directory to walk.
 * @returns sorted absolute paths, or undefined when the directory does not exist.
 */
async function listMarkdown(directory: string): Promise<string[] | undefined> {
  const collected: string[] = []
  const walk = async (current: string, depth: number): Promise<boolean> => {
    let entries
    try {
      entries = await readdir(current, { withFileTypes: true })
    } catch {
      return depth === 0 ? false : true
    }
    for (const entry of entries.sort((left, right) => left.name < right.name ? -1 : 1)) {
      const path = join(current, entry.name)
      if (entry.isDirectory()) {
        if (depth >= MAX_DEPTH) continue
        if (entry.name.startsWith('.') || SKIPPED_DIRECTORIES.has(entry.name)) continue
        await walk(path, depth + 1)
        continue
      }
      // A symlink is followed only when it resolves to a regular file: a link to
      // another directory would make the walk escape the source it claims.
      if (entry.isSymbolicLink()) {
        try {
          if (!(await stat(path)).isFile()) continue
        } catch {
          continue
        }
      } else if (!entry.isFile()) continue
      if (/\.md$/iu.test(entry.name)) collected.push(path)
    }
    return true
  }
  const present = await walk(directory, 0)
  return present ? collected.sort() : undefined
}

/** Whether a path exists, without throwing on the expected miss. */
async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

/** Expand a leading `~` to the user's home directory. */
function expandHome(path: string): string {
  if (path === '~') return homedir()
  if (path.startsWith('~/') || path.startsWith('~\\')) return join(homedir(), path.slice(2))
  return path
}
