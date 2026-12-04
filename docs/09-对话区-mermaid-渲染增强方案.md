# 09 · 对话区 Markdown 渲染增强：mermaid 方案

> 状态：**已实现**（代码在 `packages/markdown-ext/`，验收 `test/integration/markdown-enhance.test.ts`）。
> 本文保留为决策记录：下面写的是**为什么这样实现**，实现细节以代码为准。
>
> **实现后的两处修订**（2026-11-03，属评审后的调整，与本文正文的对应段落有出入）：
> 1. **主题改为 token 驱动**：不再用 mermaid 内建的 `default`/`dark`，改为读 `--dsw-alias-*`
>    经 canvas 采样后填 `themeVariables`（`theme: 'base'`）。做法借鉴内部项目 **ucode** 的
>    `packages/ui/src/business/markdown/mermaid/mermaid-config.ts`。正文 §8 只写了
>    `theme: isDark() ? 'dark' : 'default'`，已被此修订取代。
> 2. **卡片取消标题栏**：平台本就在卡片正上方画了一条表头，自建表头会形成"两层头"。
>    四个控件改为右上角 hover / focus-within 淡入（触屏常驻），与 ucode 的
>    `HOVER_ACTION_CLASS` 同一口径。正文 §3 的"卡片工具栏"按此理解。
>    同时发现**横幅不在 `pre` 旁边**（在 `.md-code-block` 的前一个子 wrapper 里），
>    故隐藏规则用 `:has(> div > .dsh-mm)` 作用于整个原分支。
>
> 本方案大量借鉴了第三方插件 [MrmoLabs/dsh-mermaid](https://github.com/MrmoLabs/dsh-mermaid)
> （MIT，`dsh-mermaid@0.4.4`，17 star，近一月 5388 次下载）。它已在 0.2.1-rc.5 上**实测可用**，
> 本文吸收它的架构、交互与踩坑经验，并在两处做改进（识别策略、运行时投递方式）。
> §9 逐条列出「借鉴了什么 / 改进了什么 / 为什么」。

---

## 1. 约束：DSH 没有为代码围栏提供渲染钩子

对话区正文由平台包 `@deepseek-ai/dsh-client-ui-primitives` 的 `MarkdownText` 渲染：

```
dsh-client-ui-chat  AssistantMarkdown
   └─ MarkdownText(text, streaming, labels, …)        ← 平台模块
        └─ mdast（micromark + GFM + math）
             └─ renderCode(node)   ← 所有围栏都进 CodeBlock，无钩子
                  └─ CodeBlock(code, lang, …)
```

### 1.1 实测事实（均在 0.2.1-rc.5 真实实例 + Chrome 上验证）

| # | 事实 | 影响 |
|---|---|---|
| F1 | **围栏类型不进 DOM**。```mermaid 与 ```js 结构相同，`mermaid` 一词不出现在 DOM | 无法靠 DOM 直接判定，只能嗅探源码（§4） |
| F2 | **平台模块表冻结**：`Object.isFrozen===true`，`MarkdownText` 是 `writable:false,configurable:false` | 猴子补丁无效，只能 DOM 后处理 |
| F3 | **无 markdown/围栏级插槽**：全量 `SlotMap` 里最细只到 `conversation.chat.node` | 无法注册渲染器接管 |
| F4 | `exports["./src/*"]` 指向未发布的 `./src`，npm 包只有 `lib/` | 无法自建 mdast 渲染器 |
| F5 | 主题标记是 `body[data-ds-dark-theme]` + `html{color-scheme}` | 主题跟随按此判定 |
| F6 | **围栏横幅的标题能反映语言**：`js` → 横幅显示 "js"；`mermaid`/无语言/未知语言 → 统一显示本地化的 "Code" | 可作**负向**过滤（见 §4） |
| F7 | `<code>` 在任何围栏下**都没有 `language-*` class** | 不要照抄基于 class 的判定（§4.1） |

### 1.2 可用的钩子：`require.async` 懒加载分块（已实测）

DSH 的客户端模块系统**文档化支持**插件自带懒加载分块（`dsh-client-modules` README §Lazy-CJS）：

> A source `import()` split by tsdown compiles to `require.async("./client.<name>.js")`;
> its versioned sibling script arrives only when that expression runs.

**实测通过**（真实 Chrome + 真实 DSH）：插件内写 `require.async('./client.mermaid.js')`，
分块由构建产出、由 DSH 自带的 `/plugins/<包名>/client.<name>.js?rev=<rev>` 路由提供，
浏览器按需拉取并成功取回 exports（加载 ~87ms）。esbuild 对 `require.async` **原样透传、零警告**。

---

## 2. 借鉴来的总体架构

`dsh-mermaid` 的架构是对的，直接沿用：

```
DSH 渲染出普通代码块
        │
        ├─ MutationObserver 发现新代码块 / 文本变化（childList + subtree + characterData）
        │
        ├─ 稳定判定：首挂 300ms，之后每次变化 500ms 防抖
        │
        ├─ 识别（§4）→ 不是 mermaid 就什么都不做
        │
        ├─ 插入卡片 .dsh-mmd 到 pre 之前，CSS 隐藏原 pre（不动平台节点）
        │
        ├─ 串行队列渲染（一次一张，帧间让出主线程）
        │
        └─ 懒加载 mermaid 运行时 → render → 填进卡片
```

**关键取舍：卡片是"插进去"而不是"替换掉"。** 我原方案想 `replaceWith` 掉代码块，
借鉴它的做法更好——**平台节点原封不动**，插件只在自己卡片旁隐藏原 `pre`：

```css
.dsh-mmd + pre { display: none; }
```

这样 React 的 reconcile 永远看不到我们动过它的树，**大幅降低与平台抢 DOM 的风险**，
流式重渲染、历史回滚都不会因为节点被换掉而崩。

---

## 3. 借鉴来的功能与交互

| 能力 | 做法（照搬 `dsh-mermaid`） |
|---|---|
| **代码/图表切换** | 卡片工具栏 `代码` / `图表` 两个按钮，`aria-pressed` 表达状态；代码视图渲染卡片内的 `pre` 副本，**不依赖被隐藏的原 pre** |
| **全屏查看** | 固定定位遮罩 + 滚轮缩放（**以鼠标位置为锚点**）、拖拽平移、100% / 适应窗口、Esc 关闭 |
| **SVG 导出** | 序列化内联 SVG → Blob → `download`，文件名带图表类型 |
| **图表类型徽章** | 用 `diagramType` 显示 `graph` / `sequence` 等 |
| **主题跟随** | 监听 `body` 的 `data-ds-dark-theme`，变化时**全部重渲染** |
| **语言跟随** | 监听 `html[lang]` + `navigator.languages`，切语言时更新卡片文案 |
| **失败回落** | 渲染失败 → 自动切到代码视图 + 错误摘要，**源码永远还在** |
| **体积防护** | `maxTextSize: 50000`、`maxLines: 2000`、`maxEdges: 2000`，超限直接不渲染 |
| **可访问性** | 卡片内 `role="status" aria-live="polite"` 播报；SVG 加 `role="img"` + `<title>` |
| **串行渲染** | 全局队列，一次一张，每张之间 `setTimeout(0)` 让出 |
| **垃圾回收** | 卡片与源码块失联（流式期间被 host 移除）时清理，源码块恢复时**重新增强** |

这些是它迭代到 0.4.4 打磨出来的，没有理由重造。

---

## 4. 识别策略：这里**不照搬**，改为更严格的判定

### 4.1 它的问题（我复现了）

`dsh-mermaid` 的判定是：

```js
if (hasMermaidLanguage(code.classList)) return true   // 依赖 language-* class
if (hasExplicitLanguage(code.classList)) return false
return isMermaidSource(text)                          // 内容嗅探：首词在 24 个类型名里
```

但 **F7**：当前 DSH 的 `<code>` 根本没有 `language-*` class。所以前两行**永远不命中**，
实际生效的只有最后的**首词嗅探**。而嗅探集合里有 `graph` / `pie` / `block` / `timeline`
这类**普通代码里很常见的标识符**。

实测（真实实例）：

| 代码块内容 | 它的行为 |
|---|---|
| `graph = new Graph()` | ❌ 被劫持成图表卡片，渲染失败 |
| `pie = 3.14` | ❌ 被劫持，`Lexer error` |
| `block = 5` | ❌ 被劫持，`Lexical error` |
| `const a = 1` | ✅ 正常 |

原本好好的代码块变成一张报错卡片，用户得切到"代码"视图才看得见源码。**这是功能性缺陷。**

### 4.2 改进：用 mermaid 自己的解析器当判定

不维护易漂移的类型名列表，直接问 mermaid：**这段源码它认不认**。

```ts
// 抛错模式（不要用 suppressErrors，实测那样几乎不 reject）
try {
  await mermaid.parse(source)   // 认 → 正常返回；不认 → reject
  return true
} catch {
  return false
}
```

实测对比（同样 11 个样本）：

| 样本 | 首词嗅探 | `mermaid.parse` |
|---|---|---|
| `graph TD\n A-->B` | ✅ 渲染 | ✅ 认 |
| `sequenceDiagram…` | ✅ 渲染 | ✅ 认 |
| **`graph = new Graph()`** | ❌ **误判** | ✅ **拒绝** |
| **`pie = 3.14`** | ❌ **误判** | ✅ **拒绝** |
| **`block = 5`** | ❌ **误判** | ✅ **拒绝** |
| `const a = 1` / SQL / JSON | ✅ 不碰 | ✅ 拒绝 |

**代价**：判定需要先加载运行时（首次 ~87ms + 3.3MB）。用**两级过滤**把成本压住：

```
第一级（零成本，纯本地）：廉价预筛
   文本含 "mermaid"?            → 直接认（用户明确写了围栏类型）
   横幅标题 = "Code"?           → 才需要嗅探（F6：显式语言会显示成 js/python…）
   文本 < 4 行 且 首词不在类型名里 → 直接拒（绝大多数普通代码块死在这里）
        ↓ 只有极少数的灰色样本才往下走
第二级（准确）：mermaid.parse() 验证
```

> 说明：F1 决定了源码里**本来就没有** `\`\`\`mermaid` 这一行（平台把它当 info string 吃了），
> 所以第一级里的"含 mermaid"只对**正文提到 mermaid** 的情况生效——这条实际是给
> 未来的兼容留的口子，不是主判据。真正的主力是**横幅标题 + 行数预筛 + parse 验证**。

---

## 5. 运行时投递：这里也**不照搬**

### 5.1 它的做法与代价

`dsh-mermaid` 在 host 侧注册了一条 `/dsh-mermaid/mermaid-runtime.js` 路由发 3.45MB 运行时。

**实测：该路由匿名可访问（200）**，而同一实例的 `/api/session/list` 匿名访问是 **401**。
这撞在本仓库的既有硬规则上（`docs/02` V3 / `docs/05` §「不注册任何自己的业务路由」：
插件自注册的 exact 路由**不受 Host/Origin 栅栏保护**）。

> 客观说明：经 relay 公网访问时，它在 `/d/<id>/…` 下**仍要过 relay 第 ③ 层登录**，
> 所以"公网裸奔"不成立；风险面是**本机直连 / trustedHosts 场景**下的未认证公开文件。

### 5.2 我们的做法：`require.async` 分块

用 **§1.2 已实测**的分块机制，让 DSH 自己的 `/plugins/` 路由发文件：

```
dist/client.js            ← 主 bundle（观察器 + 识别 + 卡片），预计 +12~16KB
dist/client.mermaid.js    ← 分块（mermaid 本体），3.3MB / gzip 936KB / br 704KB
```

**不新增任何 host 路由、不新增配置、不碰认证边界。** 分块 URL 由平台按
`/plugins/@easyx/dsh-plus/client.mermaid.js?rev=<rev>` 生成（versioned + immutable）。

> ⚠️ 已知细节（实测）：该 URL 里 `@` 与 `/` **未做 percent-encoding**。目前工作正常；
> 若将来包名变化需重新验证。

### 5.3 构建

分块单独一次 esbuild，套与主 bundle 相同的外壳（`chunk` 字段是关键）：

```js
window.__ModuleLoader__.load({
  id: '@easyx/dsh-plus',
  chunk: 'client.mermaid.js',
  factory(require) { /* esbuild CJS 产物 */ },
})
```

主 bundle 里直接写 `require.async('./client.mermaid.js')`（esbuild 原样透传）。
构建脚本加断言：产物必须含 `require.async("./client.mermaid.js")` 与
`chunk: "client.mermaid.js"`，否则 fail。
`package.test.ts` 的 `expectedFiles` 要加这一条（硬断言，忘了会红）。

---

## 6. 模块与文件

新增私有模块 `packages/markdown-ext/`（与 `remote` 同级；当时的 `git-diff` 已于 2026-12-04 删除），
在 `dsh-plus/src/client/index.tsx` 里多调一行 `applyMarkdownExtClient(ctx)`：

```
packages/markdown-ext/src/client/
├── index.tsx         # applyMarkdownExtClient：装样式、起观察器、主题/语言监听、卸载清理
├── detection.ts      # 两级识别（纯函数为主，可单测）
├── card.tsx          # 卡片：工具栏、代码/图表切换、徽章、错误态
├── renderer.ts       # 懒加载分块、串行队列、render、并发/失效守卫
├── fullscreen.tsx    # 全屏查看：缩放/平移/复位/Esc
├── svg.ts            # 序列化、无障碍、导出
├── runtime.ts        # 分块入口：mermaid.initialize + 重导出
├── locales.ts        # zh / en
└── styles.ts         # 注入 <style>（STYLE_ELEMENT_ID 模式，原借鉴自已删除的 git-diff 模块）
```

**装配**（`dsh-plus/src/client/index.tsx`）：

```ts
export function apply(ctx: ClientContext): void {
  applyRemoteClient(ctx)
  applyGitClient(ctx)
  applyMarkdownExtClient(ctx)   // 新增
}
```

`inject` 不需要变（不需要新服务）。配置加三个扁平字段（`mermaidEnabled`、`mermaidTimeoutMs`、
`mermaidRenderTiming`），沿用现有 `Config` 展开方式。

---

## 6.5 什么时候渲染：流式中就渲染，不等对话完成

这是实测回答（真实实例 + Chrome，用 `dsh-mermaid` 跑出来的行为）。

### 6.5.1 它不等待对话完成

观察到的时序（一个 100 字符的围栏，块间隔 250ms）：

```
流式块推进中…            → 卡片已插入，显示"正在渲染图表…"
最后一个块到达           → 500ms 防抖结束
最后一个块 + ~650ms      → 图渲染完成（svg.state=ok）
之后（settled 切换）     → 图保持不变，不闪、不重建
```

也就是说：**围栏一旦出现且内容稳定 500ms，就渲染**，不等整轮对话结束。这是刻意的——
用户能在模型还在写后续段落时就先看到图。

### 6.5.2 代价：慢速流式会反复渲染半成品图

实测对比同一段 mermaid，只改块间隔：

| 块间隔 | 渲染次数 | 结果 |
|---|---|---|
| **250ms**（快于 500ms 防抖） | **1 次** | ✅ 只在稳定后渲染一次 |
| **700ms**（慢于 500ms 防抖） | **3 次** | ⚠️ 每块各渲染一次，画的是半成品图 |

所以"500ms 防抖"不是万能的：**只要模型在两块之间停顿超过 500ms**（工具调用之间、
慢模型、长思考后吐字），就会多渲染几张残缺的图，用户眼睁睁看着图反复变。

### 6.5.3 好消息：settled 切换不会冲掉已渲染的图

我专门验证了最担心的一点——**流式结束、平台把流式渲染换成 settled 渲染时，
代码块节点会不会被重建**（重建就会导致图闪一下再重画）：

```
preSurvivesChunks  : true    ← 流式追加内容时，同一个 pre 节点被复用
preSurvivesSettle  : true    ← 流式→settled 切换时，pre 节点仍然复用
codeSurvivesSettle : true    ← code 节点也复用
```

结论：**`pre`/`code` 节点在整个流式→定稿过程中保持同一个 DOM 身份**。
这意味着**没有"结束时的闪图"**——渲染好的图会原地保留。这是本方案能接受"流式中渲染"
的关键前提。

### 6.5.4 我们的改进：把"稳定"改成"稳定 + 内容像完整图"

既然代价来自"半成品也触发渲染"，就在稳定判定上再加一道门槛，**不改架构**：

| 规则 | 作用 |
|---|---|
| 稳定窗口从 500ms 提到 **800ms** | 让慢模型的停顿更容易被"跨过去" |
| 源码**未变化**且**已渲染过** → 直接跳过 | 避免内容没变还重复渲染 |
| 源码以**闭合特征**结尾（如最后一行非空且不含未闭合的 `[`/`{`/`(`）才渲染 | 半成品围栏通常停在括号中间 |
| 源码**行数少于 2 行**时先不渲染 | 只有 `graph TD` 一行时画出来没有信息量 |
| 渲染完成后若源码再变 → **保留旧图**直到新图就绪（不要先清空） | 避免"图→文字→图"的闪烁 |

> 这些都是**启发式**，不是硬保证。真正的硬保证只有一个，且我们已经有了：
> **源码节点稳定 + 渲染失败保留代码块**，所以最坏情况是"图暂时是半成品"，而不是"内容丢失"。

### 6.5.5 如果更在意观感，还有一个可选档位

**"等对话这一轮结束再渲染"** 也能实现，且信号是现成的：Chat 的回合尾部有
`data-turn-tail` 标记（`turn-tail` 节点），并且 assistant 节点的 `turn.status`
会从 `open` 变成 `closed`。

| 档位 | 行为 | 适合 |
|---|---|---|
| **A 流式中渲染**（默认，同 `dsh-mermaid`） | 图尽快出现；慢速流式会有半成品 | 想边写边看 |
| **B 回合结束再渲染** | 完全无闪烁；代价是要等到该轮结束 | 想干净、不在意等待 |

**建议先做 A**（与先例一致、实现简单、用户收益直接），把 B 作为配置项
（`mermaidRenderTiming: 'streaming' | 'turn-end'`）留给后续——**两档共用同一套渲染器**，
只是在"何时入队"上分叉。

---

## 7. 借鉴来的、必须处理的坑

这些是 `dsh-mermaid` changelog 里**真金白银修出来的**，我们一定会遇到：

| 坑 | 现象 | 处理 |
|---|---|---|
| **滚动位置漂移** | 矮代码块变高图，把"回到最新"按钮和阅读位置弄脏 | 切换/渲染前后保存并恢复滚动锚点；必要时校正「回到最新」按钮状态 |
| **卡片被 host 摘掉** | 流式期间平台重渲染，注入的卡片消失而代码块还在 | 每轮 mutation 做 GC：失联的卡片清理、恢复了源码的块重新增强 |
| **空源码块** | 流式刚开始时围栏为空 | 空就跳过；等有内容再增强 |
| **旧渲染覆盖新内容** | 慢渲染回来时文本已变 | 每次渲染带 generation，回来时校验 generation 与源码文本 |
| **一屏多图卡死** | 并发渲染抢主线程 | 串行队列 + 帧间让出 |
| **mermaid 的隐藏 tooltip 撑出滚动条** | 页面级横向/纵向溢出 | 卡片 `overflow:hidden`，tooltip 定位兜底 |
| **全屏 SVG 的 id 冲突** | 克隆进全屏后 `<style>` 里的 id 引用错乱 | 克隆时重写 id 与内部引用 |
| **卸载时的定时器泄漏** | 关插件后还有 pending 首次挂载 | `ctx.effect` 的 dispose 里清 timer、断 observer、移除卡片 |

---

## 8. 安全

```ts
mermaid.initialize({
  startOnLoad: false,
  securityLevel: 'strict',      // 关 HTML 标签、点击回调、脚本
  suppressErrorRendering: true, // 避免 mermaid 往 document 里塞临时错误 SVG
  theme: isDark() ? 'dark' : 'default',
  maxTextSize: 50_000,
  maxEdges: 2_000,
})
```

另外：源码超过 5 万字 / 2000 行**在加载运行时之前**就拒绝，避免为拒绝一个巨大输入先付 3.3MB。

---

## 9. 借鉴清单（本方案与它的一致与差异）

| 方面 | `dsh-mermaid` | 本方案 | 判断 |
|---|---|---|---|
| 落点 | MutationObserver DOM 后处理 | 同 | ✅ **直接借鉴**（这是唯一可行解，F2/F3/F4） |
| 卡片形态 | 插在 pre 前 + CSS 隐藏原 pre | 同 | ✅ **直接借鉴**（比我原来的 replaceWith 更安全） |
| 稳定判定 | 300ms 首挂 + 500ms 防抖 | 300ms 首挂 + **800ms** 防抖 + 完整度门槛 | 🔧 **小幅改进**（§6.5.4，减少半成品渲染） |
| 串行渲染 / GC / 失效守卫 | 都有 | 同 | ✅ **直接借鉴** |
| 交互（切换/全屏/导出/徽章） | 都有 | 同 | ✅ **直接借鉴** |
| 主题 / 语言跟随 | 有 | 同 | ✅ **直接借鉴**（F5 的判据已复验） |
| 体积防护 | maxTextSize/maxEdges | 同 | ✅ **直接借鉴** |
| **识别策略** | 首词嗅探（会误伤普通代码块） | **两级过滤 + `mermaid.parse`** | 🔧 **改进**（§4，实测更准） |
| **运行时投递** | host 自注册路由（匿名可访问） | **`require.async` 分块** | 🔧 **改进**（§5，不破坏 V3） |
| 安装形态 | 独立 npm 包 + 自带 patch + 安装器 | 并入 `@easyx/dsh-plus` | 组织差异（我们已有插件骨架） |

**没有借鉴的**：它的安装器 CLI、独立的 cordis.patch.yml —— 我们已经有自己的插件装配方式。

---

## 10. 落地步骤

| 步 | 内容 | 验收 |
|---|---|---|
| 1 | 建模块骨架 + 配置字段 + 装配 | `npm run typecheck` 干净 |
| 2 | `detection.ts` 两级识别 + 单测（§4 全部样本） | `npm run test:unit` |
| 3 | 构建分块 + 构建期断言 + `package.test.ts` | 产物含分块与断言串 |
| 4 | `renderer.ts`：懒加载、串行队列、失效守卫 | e2e 见 §11 |
| 5 | `card.tsx` + 切换 + 错误回落 | e2e |
| 6 | 全屏 + SVG 导出 + 无障碍 | e2e |
| 7 | 主题/语言跟随、滚动位置修复 | 手工 + e2e |
| 8 | 文档：`docs/02` 记 DOM 契约、README 进度表、`docs/05` 记构建路线 | 按 `AGENTS.md` §5 |

## 11. 验证

- **单测**：识别两级过滤的全部分支（纯函数，无 DOM）；SVG 序列化/导出。
- **契约测试**（最重要）：真实 DSH + Chrome，断言
  ①```mermaid 出图 ②```js 里的 `graph = new Graph()` **不被劫持**（这是与它拉开差距的地方）
  ③语法错误的 mermaid 保留源码 + 错误提示 ④代码/图表切换可用。
- **包测试**：`expectedFiles` 增加分块；`boot.spec.ts` 断言分块可 `GET`。

> **契约测试是外部 DOM 契约的唯一护栏。** `md-code-block` / `data-code-block-banner` /
> `data-code-block-content` 这些选择器一旦被平台改掉，增强会**静默失效**（图不出现、
> 代码块还在、不报错）。所以要把这些选择器集中成常量，并在 `docs/02` 登记依赖。

## 12. 风险与取舍

| 风险 | 影响 | 处置 |
|---|---|---|
| 平台改 DOM 契约 | 增强静默失效 | 契约测试 + `docs/02` 登记 |
| 流式时"代码→图"跳变 | 观感 | 800ms 稳定窗口 + 完整度门槛 + 保留旧图直到新图就绪（§6.5.4） |
| 慢速流式渲染半成品 | 观感 | 同上；或切到 `turn-end` 档位（§6.5.5） |
| 首次加载 936KB(gzip) | 首图等待 | 懒加载，只在真有 mermaid 时才付 |
| `mermaid.parse` 误判残余 | `timeline = []` / `graph` 单词仍可能被认 | 实测残余极小（都是独立成行的裸词）；可再加"必须有双空格缩进或箭头"的补充规则 |
| 识别需要运行时 | 首次判定慢 | 两级过滤把绝大多数块挡在第一级 |

## 13. 一句话

**沿用 `dsh-mermaid` 已被验证的架构与交互，只把它两个已知短板换掉**——
识别改用 mermaid 自己的解析器（不误伤普通代码块），运行时改用插件分块（不新增裸路由）。
其余能抄的都抄，包括它踩过的那些坑。