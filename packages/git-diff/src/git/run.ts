/**
 * Running git through the harness's subprocess seam.
 *
 * Three properties matter here and none of them come for free with a plain
 * `child_process` call:
 *
 *   - **argv, never a shell.** Every argument is passed as its own element, so a
 *     path containing a space, a quote or a newline cannot become syntax.
 *   - **a scrubbed environment.** `ctx.subprocess` drops credential-shaped names
 *     from the ambient environment, and the explicit overlay below removes the
 *     remaining reasons a git invocation would behave differently than the
 *     repository's own content implies: user and repository configuration
 *     (hooks, `core.pager`, aliases, `includeIf`), the terminal prompt, the
 *     optional lock file, and the ambient locale.
 *   - **bounded output and time.** A repository can be enormous and a `git` can
 *     be a slow filesystem call away; both limits are explicit rather than
 *     inherited.
 *
 * A non-zero exit is returned, not thrown. "Is this a repository?" and "does
 * this ref exist?" are questions whose answers are exit codes, and only the
 * caller knows which codes mean what for the command it ran.
 */

import type { Context } from '@deepseek-ai/cordis'
// Type-only, and load-bearing: this declaration file carries the
// `declare module '@deepseek-ai/cordis'` augmentation that adds `ctx.subprocess`.
import type {} from '@deepseek-ai/dsh-subprocess'
import { GitRequestError } from './paths.js'

/** Milliseconds a git child gets to exit once termination starts. */
const TERMINATE_GRACE_MS = 2_000

/** Retained stderr tail, used for diagnostics on a failed command. */
const STDERR_TAIL_BYTES = 16 * 1024

/** Default in-memory stdout cap for one git command. */
export const DEFAULT_MAX_BYTES = 8 * 1024 * 1024

/** Default wall-clock budget for one git command. */
export const DEFAULT_TIMEOUT_MS = 10_000

/**
 * Environment every git child runs under.
 *
 * `GIT_CONFIG_COUNT=0` is the one that matters most: it makes git ignore the
 * user's and the repository's configuration files, which is what keeps a
 * `pre-commit` hook, a configured pager, or an `includeIf` from turning a read
 * into a side effect. The remaining entries cover the rest: no credential
 * prompt, no `*.lock` files written by an index read, and a locale that keeps
 * git's own output parseable.
 */
const GIT_ENV = {
  GIT_CONFIG_COUNT: '0',
  GIT_TERMINAL_PROMPT: '0',
  GIT_OPTIONAL_LOCKS: '0',
  LC_ALL: 'C',
} as const

/** One settled git command. */
export interface GitRunResult {
  /** Exit code; `null` when the process died from a signal. */
  exitCode: number | null
  stdout: string
  stderr: string
  /** stdout exceeded the cap and lost its head. */
  truncated: boolean
}

/** Per-command facts. */
export interface GitRunOptions {
  /** Directory the command runs in; the repository root for every call in this module. */
  cwd: string
  /** Caller lifetime; aborting terminates the child's process range. */
  signal: AbortSignal
  /** In-memory stdout cap for this command. */
  maxBytes?: number
  /** Wall-clock budget for this command. */
  timeoutMs?: number
}

/** The path every git command uses; resolved once per process. */
let resolvedExecutable: Promise<string> | undefined

/**
 * Resolve the git executable in this provider's execution world.
 *
 * The answer is cached: an executable does not appear or vanish between two
 * requests in a way worth re-probing for, and the lookup itself spawns a child
 * in some providers.
 *
 * @param ctx - plugin context carrying the subprocess service.
 * @returns the canonical path, or `undefined` when git is not installed.
 */
export async function resolveGit(ctx: Context): Promise<string | undefined> {
  resolvedExecutable ??= ctx.subprocess.resolveExecutable('git').catch(() => '')
  const executable = await resolvedExecutable
  return executable === '' ? undefined : executable
}

/**
 * Run one git command to completion.
 *
 * @param ctx - plugin context carrying the subprocess service.
 * @param executable - resolved git path from {@link resolveGit}.
 * @param args - git arguments; never shell-interpreted.
 * @param options - working directory, lifetime, and limits.
 * @returns the exit facts and collected output.
 * @throws {GitRequestError} with a message starting `timeout:` when the budget
 *   elapsed, or when the caller aborted the request.
 */
export async function runGit(
  ctx: Context,
  executable: string,
  args: readonly string[],
  options: GitRunOptions,
): Promise<GitRunResult> {
  const timeout = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  const signal = AbortSignal.any([options.signal, timeout])
  const handle = ctx.subprocess.spawn({
    argv: [executable, ...args],
    cwd: options.cwd,
    stdio: {
      stdin: 'ignore',
      stdout: { maxBytes: options.maxBytes ?? DEFAULT_MAX_BYTES },
      stderr: { maxBytes: STDERR_TAIL_BYTES },
    },
    graceMs: TERMINATE_GRACE_MS,
    signal,
    // The subprocess seam scrubs the ambient environment first; these entries
    // survive that scrub because they are stated explicitly.
    env: { ...GIT_ENV },
  })

  const outcome = await handle.done
  // The classification is read from the signal this call owns, never inferred
  // from the exit code: a terminated child reports `null`, which is also what a
  // signal-killed child normally reports.
  if (signal.aborted) {
    handle.terminate()
    throw new GitRequestError(
      timeout.aborted
        ? `timeout: git ${args.join(' ')} exceeded ${String(options.timeoutMs ?? DEFAULT_TIMEOUT_MS)}ms`
        : `timeout: git ${args.join(' ')} was cancelled`,
    )
  }

  const stdout = handle.collected.stdout?.readFrom(0)
  const stderr = handle.collected.stderr?.readFrom(0)
  return {
    exitCode: outcome.exitCode,
    stdout: stdout?.text ?? '',
    stderr: stderr?.text ?? '',
    truncated: stdout?.lossy ?? false,
  }
}

/**
 * Run git and reject a failed command with its stderr.
 *
 * @param ctx - plugin context carrying the subprocess service.
 * @param executable - resolved git path.
 * @param args - git arguments.
 * @param options - working directory, lifetime, and limits.
 * @returns the settled result of a command that exited zero.
 * @throws {Error} when git exited non-zero; the message carries its stderr tail.
 */
export async function runGitOk(
  ctx: Context,
  executable: string,
  args: readonly string[],
  options: GitRunOptions,
): Promise<GitRunResult> {
  const result = await runGit(ctx, executable, args, options)
  if (result.exitCode !== 0) {
    const detail = result.stderr.trim().split('\n').slice(0, 4).join('; ')
    throw new Error(`git ${args[0] ?? ''} failed (${String(result.exitCode)}): ${detail}`)
  }
  return result
}
