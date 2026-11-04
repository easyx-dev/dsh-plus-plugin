/**
 * Configuration fields contributed by the dsh-plus agent-commands module.
 *
 * Merged into the plugin's top-level Config schema by `dsh-plus/src/index.ts`,
 * so field names and defaults are part of the user-visible config contract.
 */

import Schema from '@deepseek-ai/schemastery'

/** Flat field map merged into the plugin's top-level Config schema. */
export const agentCommandsConfigFields = {
  /**
   * Whether Markdown commands under `.agents/{commands,prompts}` are exposed as
   * slash commands in the DSH composer.
   *
   * Off means the module registers nothing at all, including `/prompts`.
   */
  commandFilesEnabled: Schema.boolean().default(true),
  /**
   * Directory patterns scanned under each discovered project root, in priority
   * order: an earlier source wins a name collision.
   */
  commandFilesSources: Schema.array(Schema.string()).default(['.agents/commands', '.agents/prompts']),
  /**
   * Directory patterns scanned under the shared agent home (`DSH_AGENTS_HOME`,
   * default `~/.agents`). User-level commands load for every session, so a
   * project command of the same name wins.
   */
  commandFilesUserSources: Schema.array(Schema.string()).default(['.agents/commands', '.agents/prompts']),
  /**
   * Upper bound for one command file. A larger file is skipped with a warning
   * instead of being partially read into a model message.
   */
  commandFilesMaxBytes: Schema.natural().min(1024).max(262_144).default(65_536),
  /** Whether discovered roots are polled so added, removed, and renamed files take effect live. */
  commandFilesWatch: Schema.boolean().default(true),
  /** Poll interval for the directory signature; the feature uses polling only, never inotify. */
  commandFilesPollMs: Schema.natural().min(250).max(60_000).default(2_000),
  /**
   * Whether the text handed to the model starts with an HTML comment naming the
   * command and its source file. The comment is model-visible, so an operator
   * who wants the raw body can switch it off.
   */
  commandFilesAnnotate: Schema.boolean().default(true),
}

/** The agent-commands module's slice of the plugin configuration. */
export interface AgentCommandsConfig {
  readonly commandFilesEnabled: boolean
  readonly commandFilesSources: readonly string[]
  readonly commandFilesUserSources: readonly string[]
  readonly commandFilesMaxBytes: number
  readonly commandFilesWatch: boolean
  readonly commandFilesPollMs: number
  readonly commandFilesAnnotate: boolean
}
