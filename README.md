# dsh-plus-plugin

为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）开发的**私人专用公网访问插件**：把不在身边的机器/服务器上的 DSH，通过自建 relay 暴露到公网，让你能从任意浏览器远程操控它。

> ⚠️ **先读这里**：隧道打通 = 目标机上的任意命令执行权（DSH 当前只有 owner 一种身份）。这不是缺陷，是本方案的既定前提。详见 [docs/04-风险与运维.md](docs/04-风险与运维.md)。

> 📌 **本仓库只是方案的一半**：公网侧的 relay（隧道服务端 + 管理端）是同级目录的独立仓库 [`../dsh-plus-relay`](../dsh-plus-relay)。两者由伞仓库 `dsh-super` 组织，跨仓库的现状核对与文档漂移清单在其 `docs/` 下。

> 📦 **本仓库只代表一个插件**：插件名 `dsh-plus`，发布包 `@easyx/dsh-plus`。仓库根目录的
> `dsh-plus/` 是插件主入口（唯一发布目标）；出站隧道与 `.agents` 命令桥是它内部的两个同级模块
> `@dsh-plus/remote`、`@dsh-plus/agent-commands`，对话区 Mermaid 增强是第三个只占浏览器半边的
> `@dsh-plus/markdown-ext`（均 `private: true`，构建时内联进主包）。

## 文档

从 [docs/README.md](docs/README.md) 开始。全部设计依据与**实测证据**在 [docs/02-验证记录.md](docs/02-验证记录.md)。

上线部署见 [docs/08-部署与生产配置.md](docs/08-部署与生产配置.md)（含公网验证清单与症状速查）。

> ⚠️ **历史结论曾被推翻**：[docs/06](docs/06-隧道协议.md) §7 与 [docs/07](docs/07-relay-剪裁方案.md) §6 早期写的「必须独立域名 + Host 路由、不能用路径前缀」**与实际实现不符**。实际是**单域名 + `/dsh_relay` 路径前缀**（DSH 占根，relay 管理端让路）。相关章节已就地修正；阅读旧提交或旧引用时**以代码为准**。完整漂移清单见 `dsh-super/docs/04-文档漂移与修正.md`。

## 目录结构

```
docs/                      方案、验证证据、实施计划、风险、工程约定、隧道协议、relay 方案、部署
dsh-plus/                  ★ 插件主入口 / 唯一发布包（@easyx/dsh-plus）
  src/index.ts             宿主编排入口：合并 Config、装配 remote + agent-commands
  src/client/index.tsx     唯一浏览器入口：装配 remote + markdown-ext 的 client
  scripts/build.mjs        esbuild：宿主单文件 bundle + 浏览器单文件 bundle
  dist/                    构建产物（gitignore）：index.js + client.js
  cordis.patch.yml         bundle patch（[]，由 profile patch 显式挂载）
packages/
  remote/                  私有模块：隧道 + 侧栏 Relay 入口与弹窗（源码 src/，测试产物 dist/）
  agent-commands/          私有模块：`.agents/{commands,prompts}` → `/` 斜杠命令（仅 Host）
  markdown-ext/            私有模块：对话区 mermaid 渲染增强（仅 client）
test/                      Vitest 测试：unit（纯逻辑）+ integration（真实 DSH / relay）
package.json               根 workspace（npm workspaces；构建/打包/测试脚本）
tsconfig.{base,host,client,test}.json
vitest.config.ts
```

源码全部在 `src/`（宿主 + `src/client/`），构建产物统一在各自包的 `dist/`，不再与源码同级。
模块的 `dist/` 只服务测试与类型检查，**不进 tarball**；发布形态是 `dsh-plus/dist/index.js` +
`dsh-plus/dist/client.js`。

## 快速开始

```bash
# 安装、类型检查（源码 + 测试）、构建
npm install
npm run typecheck
npm run build

# 生成可发布的 tarball（dist/easyx-dsh-plus-<version>.tgz）
npm run pack

# 测试：unit 快；integration 会构建并起真实 DSH（relay 未构建时相关用例自动跳过）
npm test
npm run test:unit          # 只跑纯逻辑
npm run test:integration   # 只跑进程级集成
npm run test:e2e           # Playwright 浏览器冒烟（需要本机 Chrome + dsh）
npm run test:watch         # 开发时监听
```

测试文件与覆盖见 [docs/05-工程约定.md](docs/05-工程约定.md) §6 与 `test/` 目录；
集成测试使用隔离的 `DSH_HOME`、临时 SQLite 与临时 git 仓库，不触碰 `~/.dsh`。
浏览器冒烟用系统 Chrome（`PLAYWRIGHT_CHANNEL=chromium` 可改用 Playwright 自带浏览器），验证 boot graph、
bundle 可执行与侧栏入口。

### 发布

打 `v*` tag 即发布，流程在 [.github/workflows/ci.yml](.github/workflows/ci.yml)：

1. `verify-version`：tag 去掉 `v` 必须等于 `dsh-plus/package.json` 的 `version`，不等就几秒内失败；
2. `test` / `e2e`：typecheck、unit/integration、浏览器冒烟；
3. `publish`：前三个 job 全绿后 `npm publish -w @easyx/dsh-plus --provenance`，
   发到 **registry.npmjs.org**（不是本机 `.npmrc` 里的 npmmirror）。

所以发版只有两步：改 `dsh-plus/package.json` 的 `version` → 提交、打同名 tag、推 tag。
`workflow_dispatch` 手动运行只跑验证，**不发布**。需要仓库 secret `NPM_TOKEN`（npmjs 的 Automation token）。
推送 main 与 PR 都不触发。

> **`repository` 字段是必需的**：`npm publish --provenance` 会把包里声明的
> `repository.url` 与「构建实际发生在哪个 GitHub 仓库」做比对，缺失或不一致直接 422
> （`Failed to validate repository information`）。它在 `dsh-plus/package.json` 里，
> `test/integration/package.test.ts` 有断言兜住。
>
> ⚠️ **GAT 直发会被降级成「暂存」**：npm 正在限制跳过 2FA 的 granular token 直接发布，
> 用 `NPM_TOKEN` 发布时 registry 返回 201、CI 全绿，但版本不进公开列表，只在 registry
> 上留一个 `0.0.0-stage` 占位包。所以 publish job 末尾会回查 `npm view`，没出现就报错
> 并打印 `npm stage approve` 的处理步骤。彻底的解法是给包配 **Trusted Publishing**
> （npmjs → 包 → Settings → Trusted publishing 绑定本 workflow），之后 direct publish
> 不再降级、可以删掉 `NPM_TOKEN`。

## 当前进度

| 阶段 | 内容 | 状态 |
|---|---|---|
| 第 0 步 | 骨架 + 装载/端口/Host 验证 | ✅ 6/6 通过 |
| 第 1a 步 | 隧道核心（协议 + 上游转发，含 WS 升级） | ✅ 11/11 通过 |
| 第 1b 步 | 出站隧道客户端（混合帧 + 真实 WS 传输 + 重连） | ✅ 47/47 通过（三层） |
| 第 2a 步 | relay 剪裁（fsdx）+ 管理端账号授权绑定 + 三层认证 | ✅ 端到端通过（注册码通道已于 2026-10-31 删除） |
| 第 2b 步 | 设备管理（列表/停用/吊销/立即断开）+ 审计 | ✅ 20/20 通过 |
| 第 2c 步 | 硬化（强制 HTTPS/HSTS、路径分类） | ✅ 10/10 通过 |
| 第 3 步 | 客户端半边的侧栏 Relay 入口（点登录 → relay 管理端账号授权） | ✅ 代码完成，实测可挂载 |
| 第 4 步 | 工作台 Git（右栏标签：改动树 + diff + 提交历史） | ⛔ 已移除（2026-12-04，DSH 官方已提供该界面） |
| 第 5 步 | 对话区 Markdown 增强（mermaid 围栏 → 图表） | ✅ 代码完成，`markdown-enhance` 3/3 通过 |

> 进度数字是各阶段测试的检查项。第 2b/2c 步的**代码**已完成并实测通过；其中 2b 的「设备管理页」在 relay 仓。

### 第 5 步：对话区 mermaid 渲染

助手回复里的 \`\`\`mermaid 围栏渲染成可交互图表：代码/图表切换、全屏缩放平移、下载 SVG，
跟随明暗主题与界面语言。方案与实测依据见 [docs/09](./docs/09-对话区-mermaid-渲染增强方案.md)。

首先借鉴了内部项目 **ucode** 的既有实现（`packages/ui/src/business/markdown/mermaid/`）：
主题不是套 mermaid 内建配色，而是把 `--dsw-alias-*` 语义 token 采样成 `rgb()` 填进
`themeVariables`；卡片**不设自己的标题栏**（平台已有一条表头，再叠一条就是两层头），
四个控件改为**卡片外**的右上角 hover 淡入（触屏常驻），与 ucode 的 `HOVER_ACTION_CLASS` 同一口径——
放在卡片内会盖住宽图右侧的节点。**双击图**等同「全屏」（ucode 的 `md-mermaid` 也是这个手势），
按钮保留给可发现性与键盘用户。

三条要知道的实现取舍：

| 取舍 | 原因 |
|---|---|
| **DOM 后处理，不是插槽** | DSH 没有围栏级渲染钩子：info string 不进 DOM、平台模块表冻结、最细的槽位只到 `conversation.chat.node`（实测 F1–F4） |
| **卡片"盖住"原代码块而非替换** | 平台节点保持同一 DOM 身份，React 跨「流式→定稿」切换不会重建，图不会闪 |
| **识别用 Mermaid 自己的 parse()** | 首词嗅探会把 `graph = new Graph()` / `pie = 3.14` 这类普通代码劫持成报错卡片（本文档 §4 有对照实测） |

运行时以懒加载分块交付（`dist/client.mermaid.js`，3.3MB / gzip 936KB），
**不注册任何 host 路由**——分块走 DSH 自己的 `/plugins/`，不破坏 `docs/02` V3 的栅栏约定。

> ⚠️ 依赖平台内部 DOM 契约（`.md-code-block`、`[data-code-block-banner]`、`[data-code-block-content]`）。
> `test/integration/markdown-enhance.test.ts` 是这条契约的唯一护栏：平台改版会让增强静默失效。

### 第 4 步：工作台 Git（已移除）

原「代码改动」标签页（改动树 + 提交历史 + 对比页）随 `packages/git-diff/` 一并删除：
DSH 官方已提供代码改动/对比界面，插件里这份不再需要。宿主侧 4 条 `/api/git.*` 路由、
`gitEnabled` / `gitTimeoutMs` 配置项与 `test/{unit,integration}/git-*` 用例同时消失。

### 第 3 步：侧栏 Relay 入口与热更新

插件现在自带**浏览器半边**（`client.js`），在 DSH **左侧栏底部、账户行右侧**放一个
地球图标（「Relay 中继」），点击弹出配置窗口：填 relay 域名 → 点「登录」→ 打开授权页 →
用 relay **管理端账号**登录并确认 → 设备密钥由**宿主进程**落库，浏览器始终接触不到密钥。
绑定成功后插件**立即重拨**（不用重启 DSH），面板里能看到隧道状态；「解除绑定」只清本机凭据。

这是设备接入的**唯一通道**（`bind.ts` + `client.js`）：管理端「签发注册码」那条旁路
已于 2026-10-31 整体删除，设备因此必然归属某个管理端账号。

> ⚠️ **装了包不等于看得到 UI。** 本 bundle 的 `cordis.patch.yml` 是 `[]`，
> 不会自己产生 Loader 行；必须在 **profile 的 patch 层**显式 `insert`。
> 否则宿主可能正常加载，但客户端半边永远进不了 `window.__DSH_BOOT__`，
> 界面里什么都不会出现——**此时重启无效**，因为读的是同一份空配置。
> 完整步骤见 [08-部署与生产配置 §3.2](docs/08-部署与生产配置.md)。

**热更新**：改 patch 层约 3 秒生效、改 `dsh-plus/dist/client.js` 约 1–2 秒生效，**都不需要重启**；
改宿主 bundle 默认不重载，需在 patch 层给 `hmr` 配 `root` 指向 `dsh-plus` 包目录
（见 docs/08 §3.2）。模块源码改动后必须重新 `npm run build` 才会进入 bundle。

## 方案要点

- **帧协议**：控制帧走 JSON 文本（可读），数据帧走二进制（省 ~33% 开销），可切 `json` 模式排查 → [06-隧道协议](docs/06-隧道协议.md)
- **三层认证**：管理端账号登录 + 一次性设备码绑定 → 隧道接入认证（长期密钥）→ 浏览器访问认证（relay 登录）
- **relay**：基于 [fsdx](https://github.com/easyx-dev/fsdx) 剪裁；Nitro 3 原生支持 WebSocket，无需引入新框架 → [07-relay-剪裁方案](docs/07-relay-剪裁方案.md)
- **单域名**：relay 自己占根（`/`、`/admin/*`），DSH 只占 `/d/<设备 ID>/`；同一域名下可同时在线多台

## 核心机制（一句话）

隧道只转发字节，**认证完全复用 DSH 原生链**：公网 authority 写进 `trustedHosts` + 原样透传 `Host` 头，DSH 的 token → cookie → `/api` 认证就整条自动工作，插件无需任何认证代码。

> 单域名部署下，「公网 authority」与「relay 自己的域名」是同一个。

## 关于私有性

「私人专属」靠**分发控制**实现，不靠代码。DSH 插件在宿主机进程内运行、**无沙箱**，安装即完全信任。
发布使用 `@easyx/dsh-plus` scope；不要改成公共无 scope 名（`dsh-plus` 已被他人占用），也不要把
设备密钥、profile 配置或日志一起提交/发布。
