/**
 * `dshGit` namespace dictionaries.
 *
 * The namespace merge lives beside its key set, so any module naming
 * `TranslateNS<'dshGit'>` needs only this file, whichever entry a program loads
 * first.
 *
 * The diff labels are the platform comparison primitive's chrome: it takes its
 * copy from the owning render site so every surface names the same actions the
 * same way.
 */

import type {} from '@deepseek-ai/dsh-client-ui-slots'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Git panel name, guide entry, tree chrome, comparison labels, and failure lines. */
    dshGit: DshGitKey
  }
}

/** Simplified Chinese dictionary and key-set source of truth. */
export const zh = {
  'tab.title': '代码改动',
  'guide.title': '代码改动',
  'guide.description': '浏览当前仓库的改动与提交历史',
  'view.changes': '改动',
  'view.history': '历史',
  'diff.pickFile': '在左侧选择一个改动文件查看差异。',
  'diff.group': '对比与刷新',
  'split.resize': '调整两侧宽度',
  'changes.staged': '已暂存',
  'changes.unstaged': '未暂存',
  'changes.clean': '没有未提交的改动。',
  'changes.truncated': '改动太多，只列出了一部分。',
  'changes.status': '变更类型：{status}',
  'submodule.badge': '子模块',
  'diff.empty': '这个文件没有差异。',
  'diff.binary': '二进制文件，git 不展开差异。',
  'diff.loading': '正在读取差异…',
  'diff.chunkFailed': '差异组件加载失败：{message}',
  'diff.split': '并排对比',
  'diff.unified': '单栏对比',
  'diff.splitAria': '切换并排对比',
  'diff.wrap': '自动换行',
  'diff.nowrap': '取消自动换行',
  'diff.wrapAria': '切换自动换行',
  'history.empty': '这个仓库还没有提交。',
  'history.more': '加载更多',
  'history.loading': '正在读取提交…',
  'status.noRepo': '当前会话的工作目录不在 git 仓库里。',
  'status.noGit': '这台机器上没有找到 git。',
  'status.loading': '正在读取仓库…',
  reload: '重新读取',
} satisfies Record<string, string>

/** Git dictionary key union. */
export type DshGitKey = keyof typeof zh

/** English dictionary, checked against the Chinese key set. */
export const en = {
  'tab.title': 'Code changes',
  'guide.title': 'Code changes',
  'guide.description': "Browse this repository's changes and history",
  'view.changes': 'Changes',
  'view.history': 'History',
  'diff.pickFile': 'Select a changed file on the left to see its diff.',
  'diff.group': 'Comparison and refresh',
  'split.resize': 'Resize the two panes',
  'changes.staged': 'Staged',
  'changes.unstaged': 'Unstaged',
  'changes.clean': 'No uncommitted changes.',
  'changes.truncated': 'Too many changes; only some are listed.',
  'changes.status': 'Change type: {status}',
  'submodule.badge': 'submodule',
  'diff.empty': 'No differences in this file.',
  'diff.binary': 'Binary file; git does not expand its differences.',
  'diff.loading': 'Reading the comparison…',
  'diff.chunkFailed': 'The comparison component could not be loaded: {message}',
  'diff.split': 'Side-by-side comparison',
  'diff.unified': 'Unified comparison',
  'diff.splitAria': 'Toggle side-by-side comparison',
  'diff.wrap': 'Wrap lines',
  'diff.nowrap': 'Do not wrap lines',
  'diff.wrapAria': 'Toggle line wrapping',
  'history.empty': 'This repository has no commits yet.',
  'history.more': 'Load more',
  'history.loading': 'Reading commits…',
  'status.noRepo': "This session's working directory is not in a git repository.",
  'status.noGit': 'git was not found on this machine.',
  'status.loading': 'Reading the repository…',
  reload: 'Reload',
} satisfies Record<DshGitKey, string>
