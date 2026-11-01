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
 *     repository's own content implies: global and system configuration
 *     (aliases, `includeIf`, `core.pager`), every `GIT_*` variable that points
 *     git at another repository or injects a program, the terminal prompt, the
 *     optional lock file, and the ambient locale. Repository configuration
 *     itself cannot be disabled from the environment; the `--no-ext-diff` and
 *     `--no-textconv` flags every diff/show read carries are what keep a
 *     repository's `diff.external` from running a program.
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
 * Two layers are needed, and `GIT_CONFIG_COUNT=0` alone is neither of them: it
 * does **not** make git ignore configuration files, so a repository's
 * `diff.external` or an ambient `GIT_EXTERNAL_DIFF` would still run a program
 * (and replace the diff body with its output). The overlay therefore:
 *
 *   - pins the global and system configuration to the null device and disables
 *     the system file outright, so a user's `diff.external`, alias, pager or
 *     `includeIf` never reaches a read;
 *   - tombstones the ambient variables that redirect git at another repository
 *     or object store, or name a program for it to run. `undefined` is the
 *     subprocess seam's delete marker; an empty string would instead be a path
 *     or a command;
 *   - keeps the terminal prompt, the optional lock file and the locale fixed so
 *     a read stays parseable and side-effect free.
 *
 * Repository configuration is not covered by either layer (git has no
 * environment knob for it), which is why every diff/show invocation also passes
 * {@link NO_EXTERNAL_DIFF}.
 */
const GIT_ENV: NodeJS.ProcessEnv = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_COUNT: '0',
  GIT_TERMINAL_PROMPT: '0',
  GIT_OPTIONAL_LOCKS: '0',
  LC_ALL: 'C',
  GIT_DIR: undefined,
  GIT_WORK_TREE: undefined,
  GIT_INDEX_FILE: undefined,
  GIT_OBJECT_DIRECTORY: undefined,
  GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
  GIT_COMMON_DIR: undefined,
  GIT_NAMESPACE: undefined,
  GIT_EXTERNAL_DIFF: undefined,
}

/**
 * Flags every `git diff` and `git show` read carries.
 *
 * `--no-ext-diff` refuses an external diff driver however it was configured —
 * repository `.git/config`, a global file, or the environment — and
 * `--no-textconv` refuses a configured text-conversion program. Both would
 * otherwise execute code chosen by the repository and replace the body this
 * module parses.
 */
export const NO_EXTERNAL_DIFF = ['--no-ext-diff', '--no-textconv'] as const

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
 * @throws {GitRequestError} with kind `timeout` when the budget elapsed, or
 *   when the caller aborted the request. The message names the subcommand only:
 *   the argv is not the browser's business and may carry absolute paths.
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
    const subcommand = args[0] ?? ''
    throw new GitRequestError(
      timeout.aborted ? `git ${subcommand} timed out` : `git ${subcommand} was cancelled`,
      'timeout',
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
