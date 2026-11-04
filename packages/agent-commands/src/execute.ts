/**
 * Executing one command: read the body, expand it, hand it to the agent.
 *
 * Shared by the two sources a command can come from — a discovered file under
 * `.agents`, and a built-in body shipped with this plugin — because both end in
 * the same place: one user turn that the session log records like any other.
 *
 * The message is built by hand rather than through `createUserMessage`, because
 * that factory lives in `@deepseek-ai/dsh-llm`, which this plugin deliberately
 * does not depend on at runtime (see docs/05-工程约定.md §2). The object below
 * is the same shape that factory produces, and the session validates it on
 * append — verified against the live harness.
 */

import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { expandBody } from './expand.js'
import { parseFrontmatter } from './frontmatter.js'
import type { CommandInvocation, CommandResult, ContentBlock } from './types.js'

/** One command body, however it was obtained. */
export interface ResolvedBody {
  /** Frontmatter already removed; placeholders still unexpanded. */
  readonly body: string
  /** Command name, used in the receipt and the annotation. */
  readonly name: string
  /** Where the body came from, for the annotation. */
  readonly origin: string
  /** Short path or label for the receipt. */
  readonly label: string
}

/**
 * Run one command from a body already resolved in memory.
 *
 * A built-in has no file to re-read, so this is the only path it needs; a
 * discovered file is resolved to one of these first.
 *
 * @param invocation - the registry's invocation.
 * @param resolved - the body and its provenance.
 * @param annotate - whether to prefix a source comment to the model-facing text.
 * @returns a UI-facing receipt, or an error when the turn could not be queued.
 */
export function executeResolved(
  invocation: CommandInvocation,
  resolved: ResolvedBody,
  annotate: boolean,
): CommandResult {
  if (invocation.signal.aborted) return { kind: 'error', text: `/${resolved.name}: cancelled` }
  const { text } = expandBody(resolved.body, invocation.rawInput)
  const content: ContentBlock[] = [
    ...invocation.attachments,
    { type: 'text', text: annotate ? `<!-- ${resolved.origin} -->\n\n${text}` : text },
  ]
  try {
    invocation.agent.followup(buildUserMessage(content))
  } catch (error) {
    return { kind: 'error', text: `/${resolved.name}: could not reach the session (${messageOf(error)})` }
  }
  return {
    kind: 'success',
    text: `/${resolved.name} → ${resolved.label} (${String(text.length)} characters) submitted`,
  }
}

/**
 * Execute one `.agents` command from its file.
 *
 * The body is read here rather than at scan time, so an editor save takes effect
 * without re-registration; a file deleted since the scan reports an error
 * instead of sending stale text to the model.
 *
 * @param invocation - the registry's invocation.
 * @param command - the scanned file this command resolved to.
 * @param annotate - whether to prefix a source comment to the model-facing text.
 * @param maxBytes - read bound, re-applied because the file may have grown since the scan.
 * @returns a UI-facing receipt, or an error when the file is gone or unusable.
 */
export async function executeFile(
  invocation: CommandInvocation,
  command: { readonly name: string; readonly path: string; readonly relativePath: string; readonly origin: string },
  annotate: boolean,
  maxBytes: number,
): Promise<CommandResult> {
  if (invocation.signal.aborted) return { kind: 'error', text: `/${command.name}: cancelled` }
  let raw: string
  try {
    raw = await readFile(command.path, 'utf8')
  } catch {
    return { kind: 'error', text: `/${command.name}: ${command.relativePath} no longer exists` }
  }
  if (Buffer.byteLength(raw, 'utf8') > maxBytes) {
    return { kind: 'error', text: `/${command.name}: ${command.relativePath} grew past ${String(maxBytes)} bytes` }
  }
  return executeResolved(invocation, {
    body: parseFrontmatter(raw).body,
    name: command.name,
    origin: `.agents command /${command.name} (${command.origin})`,
    label: command.relativePath,
  }, annotate)
}

/**
 * Build the durable user message handed to the agent.
 *
 * @param content - admitted attachment blocks plus the expanded text block.
 * @returns a frozen message with a stable id, matching the harness factory's shape.
 */
function buildUserMessage(content: readonly ContentBlock[]): unknown {
  return Object.freeze({
    id: `msg-agent-cmd-${randomUUID()}`,
    role: 'user',
    content: Object.freeze(content.map(block => Object.freeze({ ...block }))),
    source: Object.freeze({ kind: 'user' }),
  })
}

/** Render any thrown value without trusting its `toString`. */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<unrenderable error>'
  }
}
