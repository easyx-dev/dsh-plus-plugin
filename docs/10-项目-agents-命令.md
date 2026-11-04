# 10 · 项目 `.agents` 命令：接入 `/` 唤起

> 状态：**已实现**（代码在 `packages/agent-commands/`，单元测试 `test/unit/agent-commands-*.test.ts`，
> 端到端验收 `test/integration/agent-commands.test.ts`，**7/7** 通过）。
> 本文记录**为什么这样实现**；事实清单以代码为准。

---

## 1. 目标

仓库里已经有一套给人看的固定流程文档：

```
<repo>/.agents/commands/*.md     固定流程（relay 仓库现有 6 个：deploy / code-review / derive / …）
<repo>/.agents/prompts/*.md       提示词（同一约定，另起一个目录）
```

这些文件目前只有"人工按导航找到再复制粘贴"这一种用法。本功能把它们**注册成 DSH 的斜杠命令**，
在输入框敲 `/` 就能看见并调用；调用后文件正文被展开成一条用户消息交给当前 agent。

插件另外**自带命令**（`builtins.ts`，当前一个 `/review`：审查改动并给出可执行反馈）。它解决的是
"刚装好插件、仓库里还没有 `.agents` 时 `/` 菜单里什么都没有"的问题，机制是全局注册的兜底，
详见 §3.4。

用户明确的四条决策：

| 决策 | 选择 |
|---|---|
| 能否覆盖 harness 内置命令（`/goal`、`/compact`…） | **不能**，一律跳过并告警 |
| 插件自带命令能否被 `.agents` 文件覆盖 | **能**，项目级/用户级文件优先；删掉文件即回到内置正文 |
| 是否也扫用户级 | **是**，项目级与用户级（`DSH_AGENTS_HOME`，默认 `~/.agents`）都扫 |
| 注入形态 | **默认**：一条 user 消息 + 一行来源注释（可关） |

两处「内置」含义不同，这也是本模块唯一的方向相反之处：

| 名字来源 | 谁持有 | 文件能否接管 |
|---|---|---|
| harness 内置（`goal`/`plan`/`compact`/`export`/`feedback`/`permission`） | 运行中的 DSH | 不能（保护平台语义） |
| 本模块自己的 `/prompts` | 插件 | 不能（保护排查入口） |
| 插件自带命令 `/review` | 插件 | **能**（项目适配自己的流程） |

---

## 2. 关键机制（均为实测，不是推断）

| # | 事实 | 影响 |
|---|---|---|
| M1 | 命令名必须匹配 `/^[a-z][a-z0-9_-]*$/u`；`description` 非空；**同层重名注册即抛错** | 非法名不能"漏进菜单"，它会让注册失败。归一化必须在注册前完成（`naming.ts`），失败的文件跳过并记原因 |
| M2 | `ctx.commands.register()` 的**作用域由调用方上下文决定**：从 agent 的 ctx 调用即落在该 agent 的作用域层，只对该 agent 可见，且可与同名全局命令并存（scoped shadow） | 这是本模块的立足点。已用真实 `dsh-commands` 单测形态实测：`agentCtx.get('commands').register(...)` 与「在 agent ctx 下挂 inject 子插件」等价 |
| M3 | 输入框的 `/` 菜单来源就是 Host 的 `commands.list(agent)` 目录，客户端不额外注册 | **无需任何客户端改动**：命令只带 `name` / `description` / `input.hint`，菜单自己会渲染 |
| M4 | 目录变化由 `commands/change` 事件驱动客户端失效并重拉 | 增删命令后菜单自动更新，不需要刷新页面 |
| M5 | handler 内调 `invocation.agent.followup(createUserMessage(...))` 即可把内容交给模型 | 与 `/goal`、`/plan` 同一手法；命令本身不产生模型消息 |
| M6 | 会话日志是 **zstd 压缩**的 `session.v4.jsonl.zstd`，且**按检查点落盘**（不是 `followup` 立即落盘） | 验收脚本必须先解压再轮询断言（首版测试错在按明文 grep，且立刻读取） |
| M7 | 手工构造的 user 消息（`{ id, role:'user', content, source:{kind:'user'} }`）能通过会话校验 | 因此**不需要**引入 `@deepseek-ai/dsh-llm` 运行时依赖（见 §5） |
| M8 | `app.asar` 内 0 个 `.d.ts`；`@deepseek-ai/dsh-*` 由运行中的 harness 提供 | 本模块的类型是**自描述的结构类型**（`types.ts`），运行时一律 `ctx.get(name)` |

### 2.1 `/prompts` 为什么是内置名

本模块自己注册 `/prompts` 用于内省（列出生效命令、被跳过的文件与原因、`reload` 强制重扫）。
它同时被列入"不可覆盖"名单，否则仓库里一个 `prompts.md` 就能把排查入口顶掉。

### 2.2 插件自带命令的正文为什么是字符串

`/review`（审查代码改动，给出可执行的反馈）由插件随包提供，正文是 `src/builtins.ts` 里的
字符串，不是磁盘上的 `.md`：宿主半边被 esbuild 内联成单个 `dist/index.js`，任何相对
`import.meta.url` 读文件的做法都会随构建布局漂移，而字符串在工作区、tarball 与用户机器上
完全一致。注册层次与覆盖规则见 §3.2。

由此带来一条实现约束：扫描结果只描述「磁盘上有什么」，注册状态必须另记（`held`：每个名字
当前由 `builtin` 还是 `file` 持有、对应哪个文件）。它既支撑「文件消失后还原内置」，
也是判定 `commands.list()` 里的同名项是「别的插件注册的」还是「本模块自己的全局内置」的
依据——后者若误判成前者，正好会拒掉本应覆盖内置的那个文件。

---

## 3. 发现与命名

### 3.1 两个根

| 来源 | 根 | 优先级 |
|---|---|---|
| 项目级 | 从会话工作目录向上找到的第一个含 `.git` 的目录 | 高 |
| 用户级 | `DSH_AGENTS_HOME`（默认 `~/.agents`） | 低 |

项目根向上找 `.git` 与 harness 自己的 skill 发现（`skill-filesystem` 的 `findProjectRoot`）同一口径，
避免"同一项目在两处被认成不同根"。

每个根下按 `commandFilesSources` / `commandFilesUserSources` 顺序扫描（默认
`.agents/commands` 与 `.agents/prompts`）。**先出现者胜**：同一个根内 `commands` 胜过 `prompts`，
项目级胜过用户级（这正是"用项目文件覆盖全局命令"的手段）。落败者进入 skipped 列表。

工作目录取值顺序：`ctx.workingDirectory.get(session)`（会话当前目录，可被模型改）
→ `session.header.cwd`（创建时的目录）。

### 3.2 三种来源与优先级

命令有三个来源，优先级**不是**单一的"先到先得"，而是按来源分档：

| 来源 | 注册位置 | 与同类的关系 |
|---|---|---|
| **harness 内置**（`goal`/`plan`/`compact`/`export`/`feedback`/`permission`） | 别的插件，全局 | **任何文件都不能覆盖**，一律跳过并告警 |
| **本模块内置**（`BUILTIN_COMMANDS`，当前 `/review`） | 本模块，全局 | 是**兜底基线**：同名文件（项目级或用户级）会**覆盖**它；删掉文件即恢复内置正文 |
| **`.agents` 文件** | 本模块，**per-agent 作用域** | 同档内先出现者胜（项目 > 用户，同根内 `commands` > `prompts`） |
| 本模块自身的 `/prompts` | 本模块，全局 | 与 harness 内置同档，文件不可覆盖 |

"文件覆盖本模块内置"是本模块唯一"文件优先于内置"的地方，靠的是作用域：内置注册在**全局层**，
文件注册在**agent 作用域层**，而作用域层的同名定义会 shadow 全局定义（机制 M2）。文件消失后
下一次同步会把内置重新装回该名字——这条路径已由集成测试
"lets a project file override the built-in /review" 覆盖。

### 3.3 命名归一化

```
候选 = frontmatter.name ?? 相对路径去掉 .md（嵌套目录用 '-' 连接）
归一 = NFC → 小写 → [^a-z0-9_-] 换成 '-' → 折叠连续 '-' → 去首尾 '-'
不以字母开头 → 前缀 'cmd-'
仍不合法 / 为空 / 超 48 字符 → 跳过并给出原因
```

| 文件 | 结果 |
|---|---|
| `.agents/commands/deploy.md` | `deploy` |
| `.agents/commands/Code Review.md` | `code-review` |
| `.agents/commands/release/v1.md` | `release-v1` |
| `.agents/commands/2fa.md` | `cmd-2fa` |
| `.agents/commands/发布.md` + `name: release` | `release` |
| `.agents/commands/发布.md` 无 frontmatter | **跳过**（提示加 `name:`，中文无法构成合法命令名） |

`hint` 取 frontmatter `hint` / `argument-hint`，缺省 `[<arguments>]`。
`description` 取 frontmatter `description` → 兜底 `Project command <相对路径>`，压缩空白并截断到 140 字符
（注册不接受空描述，所以兜底是必需的）。

### 3.4 跳过条件（都会出现在 `/prompts` 与 stderr）

- 名字属于**不可覆盖档**（harness 内置 `goal` / `plan` / `compact` / `export` / `feedback` / `permission`，
  以及本模块的 `prompts`）
- 名字已被**其它插件**注册（查 `commands.list(agent)`；本模块自己的注册除外，包括它的全局内置
  `/review`——否则那个本该覆盖内置的文件会被误判成"撞名"而拒掉）
- 同名在更高优先级来源中已存在
- 非 `[a-z]` 开头的不可归一化名、空名、超长名
- 非 UTF-8 文本（含 NUL 字节）、超过 `commandFilesMaxBytes`、不是常规文件

---

## 4. 展开语法

| 占位 | 替换 |
|---|---|
| `$ARGUMENTS` | 命令名之后的全部文本（去首尾空白） |
| `$1`…`$9` | 按空白切分的位置参数，缺失为空串（`$1x` = 第一个参数 + 字面 `x`） |
| `$$` | 字面 `$`（且**不算**使用了占位符） |
| 无任何占位符且输入非空 | 正文末尾追加一个段落：`正文\n\n输入` |

结果统一去掉尾部空白——以空行结尾的消息会让模型以为指令没写完。

实现上先把 `$$` 替换成哨兵再处理占位符，并且**占位符探测在转义后的文本上做**，
否则 `$$5` 会被误判成 `$5`。探测正则不加 `g`，避免 `lastIndex` 残留导致结果随调用次序变化。

给模型的文本（`annotate` 默认开）：

```
<!-- .agents command /deploy (project · commands · deploy.md) -->

<展开后的正文>
```

handler 返回 UI 回执（成功/失败 + 字符数），命令生命周期照常记入会话日志的 `command/run` / `command/done`。

**正文是调用时才读**：注册只绑定 `path`，因此改正文不需要重新注册，也不会出现"注册快照与磁盘不一致"。
文件在调用时已被删除 → 返回错误（绝不发送陈旧正文）；发现文件在扫描后被改大到超过上限 → 同样报错。

---

## 5. 依赖与构建

**不新增任何运行期依赖。** 这是刻意的：

- `@deepseek-ai/dsh-*` 由运行中的 harness 提供，`docs/05-工程约定.md` §2 记录了把某个 `dsh-*`
  peer 钉成具体 rc 号后**插件被静默禁用**的真实事故。本模块一个都不声明。
- 未使用 `@deepseek-ai/dsh-llm` 的 `createUserMessage`：该工厂属于 DSH 运行期包，
  而手工构造的消息形状（M7 实测）通过会话校验即可。为此 `registry.ts` 的注释写明了这个取舍。
- YAML 也自己解析：只需要 `description` / `name` / `hint` 三个扁平字符串，为此引一个 YAML 依赖不划算
  （`frontmatter.ts` 支持扁平 `key: value`、`|` / `>` 块标量、引号、尾随注释；嵌套结构跳过而不是报错）。

模块在 `dsh-plus/package.json` 的 `files` 中**不必**单独列出——它被 esbuild 内联进
`dist/index.js`（`build.mjs` 会断言产物里不残留 `@dsh-plus/` 导入）。

内置命令的正文（`builtins.ts`）写成**字符串常量**而不是 `.md` 文件：Host 半边是一个内联 ESM 文件，
任何相对 `import.meta.url` 的文件读都会随构建布局变化，而字符串在工作区、tarball 和用户机器上完全一致。

---

## 6. 生命周期

```
agent/created        → 扫描该 agent → 按 diff 注册/注销 → commands/change → 菜单刷新
session/event        → type 是 working-directory/change 时强制重扫该会话
agent/disposed       → 释放注册与状态（作用域本身也会随 agent 释放）
轮询（commandFilesPollMs，默认 2s）→ 重扫所有在跟踪的 agent
plugin dispose       → 清定时器 + 全部注销
```

- **刷新用轮询而非 `fs.watch`**：`fs.watch` 递归监听在 macOS/Linux 上的行为与事件可靠性差异较大，
  而这些目录通常只有几十个文件，2 秒一次的 `stat`+`readdir` 成本可忽略。定时器 `unref()`，
  不阻止进程退出。
- **签名比对**：扫描结果归约为签名（名字、描述、hint、路径、跳过项、目录），签名未变则直接返回，
  因此轮询不会无谓地 churn 菜单。**只改正文不改签名**——这正是"改正文无需重注册"的另一半保证。
- 描述变化才重注册（注册表没有 update 操作，只能先注销再注册）。
- 并发保护：一轮轮询未结束时不启动下一轮。

---

## 7. 安全边界

| 项 | 说明 |
|---|---|
| 信任模型 | `.agents/**` 与 `AGENTS.md` 同级，本来就是仓库内容影响模型行为的通道；本功能不新增信任面 |
| 不求值 | **不做**命令内容求值、不执行 shell、不做模板语言 |
| 路径边界 | 只读项目根下配置的源目录内的 `*.md`；相对源目录若逃出根目录则拒绝；`..` 无法穿越 |
| 符号链接 | 只跟随指向**常规文件**的链接，避免通过目录链接走出源目录 |
| 体积 | `commandFilesMaxBytes` 默认 64 KiB，扫描与调用各校验一次 |
| 不新开路由 | 全程只使用 `commands` 服务与平台自带的 `/` 输入源，都在 DSH 的 Host/Origin 栅栏内 |
| 参数进入日志 | `recordInput` 默认 true，故 `rawInput` 记入 `command/run`，事后可追溯 |

---

## 8. 配置项

| 字段 | 默认 | 说明 |
|---|---|---|
| `commandFilesEnabled` | `true` | 总开关；关掉则连 `/prompts` 也不注册 |
| `commandFilesSources` | `['.agents/commands', '.agents/prompts']` | 项目根下的源目录，顺序即优先级 |
| `commandFilesUserSources` | `['.agents/commands', '.agents/prompts']` | 用户级（`DSH_AGENTS_HOME`）下的源目录 |
| `commandFilesMaxBytes` | `65536` | 单文件上限 |
| `commandFilesWatch` | `true` | 是否轮询目录 |
| `commandFilesPollMs` | `2000` | 轮询间隔 |
| `commandFilesAnnotate` | `true` | 是否在正文前加来源注释 |

---

## 9. 已知限制

| 限制 | 说明 |
|---|---|
| 中文文件名必须配 `name:` | 命令名字符集由 DSH 限定为 ASCII，无法放宽 |
| 本模块内置只有 `/review` | 新增内置要写进 `builtins.ts` 的 `BUILTIN_COMMANDS`；它是"没有 `.agents` 时的基线"，不是完整命令集 |
| 远程工作区读不到 | 读的是 DSH 进程所在机器的文件；配了 `dsh-remote` 这类远端工作区时，远端仓库的 `.agents` 不生效 |
| 首次竞态 | 会话刚创建时扫描尚未完成，立刻敲 `/` 可能只看到内置命令；扫描完成后 `commands/change` 会自动补上 |
| 重注册窗口 | 描述变化时是"先注销再注册"，恰好在窗口内打开菜单会短暂少一行 |
| 无附件展开语法 | 附件按 `/goal` 的方式拼在正文前；模板里无法引用具体某个附件 |
| 只有名字/描述进菜单 | 菜单行无法显示"来自哪个文件"（Host 描述符没有该字段），用 `/prompts` 查看 |

---

## 10. 验收

```bash
npm --prefix dsh-plus-plugin run typecheck
npm --prefix dsh-plus-plugin test          # unit 150 项（含本模块 77 项）
npx --prefix dsh-plus-plugin vitest run test/integration/agent-commands.test.ts
```

集成测试（真实 DSH）覆盖 7 条：

1. 项目级、`prompts` 目录、用户级三种来源都出现在该 agent 的 `/` 目录中，`/prompts` 自身也在
2. 项目文件**可以覆盖本模块内置的 `/review`**（正文换成文件的）
3. 仓库里的 `goal.md` **不能**覆盖 harness 内置 `/goal`（描述仍是内置文案），非法名文件被跳过并告警
4. `/hello 世界` 的展开结果（`$ARGUMENTS` 与 `$1` 都替换）与来源注释**写入持久会话日志**
5. `/prompts` 列出生效命令与被跳过文件
6. 会话中途新增文件 → 出现在目录；删除 → 从目录消失（无需重启）
7. 项目无 `.agents` 时插件照常激活：内置命令与用户级命令仍在，且不泄漏其它项目的命令
