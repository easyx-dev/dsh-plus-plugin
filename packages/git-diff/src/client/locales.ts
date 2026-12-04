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
  'changes.staged': '已暂存',
  'changes.unstaged': '未暂存',
  'changes.clean': '没有未提交的改动。',
  'changes.truncated': '改动太多，只列出了一部分。',
  'changes.status': '变更类型：{status}',
  'changes.submodules': '子模块',
  'submodule.moved': '指针已更新',
  'submodule.dirty': '有未提交改动',
  'submodule.uninitialized': '未初始化',
  'submodule.notCheckedOut': '这个子模块还没有检出，看不到里面的改动。',
  'diff.empty': '这个文件没有差异。',
  'diff.badAddress': '这个标签页的地址无法解析。',
  'diff.binary': '二进制文件，git 不展开差异。',
  'diff.tooLarge': '文件太大，不展示逐行差异。',
  'diff.truncated': '差异太长，只显示了一部分。',
  'diff.loading': '正在读取差异…',
  'diff.language': '文本',
  'diff.copy': '复制',
  'diff.copied': '已复制',
  'diff.split': '并排对比',
  'diff.unified': '单栏对比',
  'diff.splitAria': '切换并排对比',
  'diff.wrap': '自动换行',
  'diff.nowrap': '取消自动换行',
  'diff.wrapAria': '切换自动换行',
  'diff.unwrap': '取消换行',
  'diff.collapse': '收起',
  'diff.expand': '展开',
  'diff.expandWithCount': '展开 {count} 行',
  'diff.collapseAria': '收起差异',
  'diff.expandAria': '展开隐藏的 {count} 行',
  'history.empty': '这个仓库还没有提交。',
  'history.more': '加载更多',
  'history.loading': '正在读取提交…',
  'history.files': '变更文件',
  'status.noRepo': '当前会话的工作目录不在 git 仓库里。',
  'status.noGit': '这台机器上没有找到 git。',
  'status.disabled': '宿主已关闭 Git 面板。',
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
  'changes.staged': 'Staged',
  'changes.unstaged': 'Unstaged',
  'changes.clean': 'No uncommitted changes.',
  'changes.truncated': 'Too many changes; only some are listed.',
  'changes.status': 'Change type: {status}',
  'changes.submodules': 'Submodules',
  'submodule.moved': 'pointer updated',
  'submodule.dirty': 'uncommitted changes',
  'submodule.uninitialized': 'not initialized',
  'submodule.notCheckedOut': 'This submodule is not checked out, so its changes cannot be read.',
  'diff.empty': 'No differences in this file.',
  'diff.badAddress': 'This tab\u2019s address could not be read.',
  'diff.binary': 'Binary file; git does not expand its differences.',
  'diff.tooLarge': 'The file is too large to show a line-by-line comparison.',
  'diff.truncated': 'The comparison is too long; only part of it is shown.',
  'diff.loading': 'Reading the comparison…',
  'diff.language': 'Text',
  'diff.copy': 'Copy',
  'diff.copied': 'Copied',
  'diff.split': 'Side-by-side comparison',
  'diff.unified': 'Unified comparison',
  'diff.splitAria': 'Toggle side-by-side comparison',
  'diff.wrap': 'Wrap lines',
  'diff.nowrap': 'Do not wrap lines',
  'diff.wrapAria': 'Toggle line wrapping',
  'diff.unwrap': 'Do not wrap',
  'diff.collapse': 'Collapse',
  'diff.expand': 'Expand',
  'diff.expandWithCount': 'Expand {count} lines',
  'diff.collapseAria': 'Collapse the comparison',
  'diff.expandAria': 'Expand {count} hidden lines',
  'history.empty': 'This repository has no commits yet.',
  'history.more': 'Load more',
  'history.loading': 'Reading commits…',
  'history.files': 'Changed files',
  'status.noRepo': "This session's working directory is not in a git repository.",
  'status.noGit': 'git was not found on this machine.',
  'status.disabled': 'The Host has the Git panel turned off.',
  'status.loading': 'Reading the repository…',
  reload: 'Reload',
} satisfies Record<DshGitKey, string>
