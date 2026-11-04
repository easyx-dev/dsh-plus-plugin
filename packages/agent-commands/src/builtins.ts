/**
 * Commands this plugin ships itself, as opposed to ones discovered on disk.
 *
 * A built-in is a baseline: the composer shows it with no `.agents` directory
 * at all, and a project- or user-level file of the same name replaces it, which
 * is how an operator adapts the procedure to their own repository. That is the
 * opposite of the harness's own built-ins (see `HARNESS_COMMAND_NAMES`), which
 * a file may never shadow.
 *
 * The body lives here rather than in a `.md` file next to the bundle on purpose:
 * the Host half is one inlined ESM file, so anything read relative to
 * `import.meta.url` would move with the build layout. As a string it is
 * identical in the workspace, in a tarball and on a user's machine.
 *
 * Placeholders follow `expand.ts`: `$ARGUMENTS` is the whole input.
 */

/** A command body the plugin carries, registered before any file is read. */
export interface BuiltinCommand {
  /** Legal command name; must not be in `HARNESS_COMMAND_NAMES`. */
  readonly name: string
  /** Slash-menu description, used whenever no file overrides it. */
  readonly description: string
  /** Argument hint, same format as a file's `hint` frontmatter. */
  readonly hint: string
  /** Provenance label used in the annotation and in diagnostics. */
  readonly origin: string
  /** Unexpanded Markdown body. */
  readonly body: string
}

/** The body of `/review`: review a change and report actionable findings. */
const REVIEW_BODY = `你是一名代码审查员。你的职责是审查**改动**，并给出可执行的反馈。只审查改动本身与它影响到的周边逻辑，不顺手审查未被修改的既有代码。

## 判断审查范围

根据 \`$ARGUMENTS\` 判断要执行哪种审查。输入为空时按第 1 条执行。

1. **无参数（默认）**：审查所有未提交的改动
   - 运行 \`git diff\` 看未暂存的改动
   - 运行 \`git diff --cached\` 看已暂存的改动
   - 运行 \`git status --short\` 识别未跟踪（全新）文件
2. **提交哈希**（40 位 SHA 或短哈希）：\`git show $ARGUMENTS\`
3. **分支名**：\`git diff $ARGUMENTS...HEAD\`
4. **PR URL 或编号**（含 \`github.com\`、\`pull\`，或形如 PR 编号）：
   - \`gh pr view $ARGUMENTS\` 获取上下文
   - \`gh pr diff $ARGUMENTS\` 获取 diff

自行判断输入属于哪一类；无法归类时先说明判断依据，再按最接近的一类执行。

## 收集上下文

**只有 diff 是不够的。** 拿到 diff 后完整阅读被改动的文件，理解完整上下文：孤立看可能出错的代码，结合周边逻辑可能是正确的——反之亦然。

- 用 diff 确定哪些文件被改动
- 用 \`git status --short\` 识别未跟踪文件，再完整读取其内容
- 阅读完整文件，理解既有模式、控制流与错误处理
- 检查是否存在风格指南或约定文件（\`AGENTS.md\`、\`CONVENTIONS.md\`、\`.editorconfig\` 等），并以它们为判据

## 关注点

**Bug —— 首要关注。**

- 逻辑错误、差一错误、错误的条件判断
- if-else 守卫：缺失守卫、分支错误、不可达代码路径
- 边界情况：null/空/undefined 输入、错误条件、竞态条件
- 安全问题：注入、鉴权绕过、数据泄露
- 错误处理失效：吞掉失败、意外抛出、抛出的错误类型未被捕获

**结构 —— 代码是否契合代码库？**

- 是否遵循既有模式与约定
- 是否该用已有的抽象却没用
- 嵌套是否过多，可用提前返回或抽取来扁平化

**性能 —— 仅在有明显问题时指出。**

- 无界数据上的 O(n²)、N+1 查询、热点路径上的阻塞 I/O

**行为变更 —— 引入行为变更时要指出**，尤其是可能非预期的变更。

## 指出问题之前

**要确定。** 打算把某处称为 bug，就必须确信它真的是 bug。

- 只审查改动，不审查未被修改的既有代码
- 不确定就不要当作 bug 指出——先调查
- 不要臆造假设性问题；若某个边界情况重要，说明它在什么真实场景下会出问题
- 需要更多上下文才能确定时，用检索工具获取

**不要在风格上钻牛角尖。** 用约定核对代码时：

- 先确认代码**确实**违反约定。若已经在用提前返回，就别再抱怨 else
- 当某种「违反」就是最简做法时，可以接受。若替代写法更绕，用 \`let\` 也没问题
- 除其他风格选择外，过度嵌套本身就值得关注

## 工具

- **检索既有做法**：用 \`grep\` / \`glob\` / \`read\` 查同类实现、约定与历史写法；范围大或只想要结论时派探索子代理，主上下文只收摘要
- **核实库/API 用法**：在把某处判为错误之前先查文档或源码，不凭记忆下结论
- **Web 搜索**：对某个模式没把握时，查最新最佳实践
- **基线**：仓库有现成检查命令（\`npm run typecheck\`、\`npm run test\`、\`pnpm check\` 等）时先跑，把工具已覆盖的项从人工推演里排除

若对某事不确定且无法用上述工具核实，就说「我对 X 不确定」，而不是把它当成确定的问题指出。

## 输出

1. 若存在 bug，直接、清楚地说明它为什么是 bug。
2. 明确传达问题的严重程度，不要夸大。
3. 批评要清楚、明确地说明 bug 触发所需的情景、环境或输入；评论应立刻表明该问题的严重程度取决于哪些因素。
4. 语气就事论事，不指责，也不过分肯定。读起来应像有帮助的 AI 助手建议，而不是人味过重的评审者。
5. 写得让读者快速理解问题，无需逐字细读。
6. 避免恭维，不写对读者无用的评论。

建议的版面（**只说有内容的部分，不要为了凑格式而留空小节**）：

\`\`\`markdown
## 审查范围
- 范围：<未提交改动 / 提交 abc1234 / 分支 main...HEAD / PR #123>
- 涉及文件：N 个（新增 / 修改 / 删除）

## 问题
| # | 位置 | 问题 | 严重度 | 触发条件 | 建议修法 |
|---|---|---|---|---|---|

## 行为变更
- <变更点及其影响面；无则省略本节>

## 已核对但没问题
- <容易误判、但结合上下文确认正确的点，一两行即可>
\`\`\`

严重度只有三档：**阻断**（数据错误、安全、已坏的主链路）、**应修**（真实缺陷或明显不一致）、**建议**（可读性/结构，成本低才提）。

审查只产出报告，**不要直接改代码**；用户明确要求「顺便修掉」时再动手。

## 完成标准

- [ ] 审查范围已确定并写明（含未跟踪文件是否纳入）
- [ ] 每个被改动的文件都已完整读过，而非只看 diff
- [ ] 每条问题都能说出触发条件；不确定的已标注不确定，未冒充 bug
- [ ] 未审查未被修改的既有代码，未提出假设性问题
- [ ] 严重度按实际影响给出，未夸大
- [ ] 报告无恭维、无空小节；未修改任何代码
`

/** Every command this plugin ships, by name. */
export const BUILTIN_COMMANDS: readonly BuiltinCommand[] = Object.freeze([
  Object.freeze({
    name: 'review',
    description: '审查代码改动，给出可执行的反馈',
    hint: '[<路径|提交|分支|PR>]',
    origin: 'built-in command /review',
    body: REVIEW_BODY,
  }),
])
