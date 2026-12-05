# @easyx/dsh-plus

为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）开发的私人专用公网访问插件：
把不在身边的机器/服务器上的 DSH，通过自建 relay 暴露到公网，让你能从任意浏览器远程操控它。

本包由一个插件主入口和三个内部模块组成（模块不单独发布，构建时打进本包）：

| 模块 | 作用 |
|---|---|
| `remote` | 出站隧道 + 侧栏 Relay 入口与设备绑定弹窗 |
| `markdown-ext` | 对话区 Markdown 增强（mermaid 围栏 → 可交互图表） |
| `git-diff` | 工作台 Git：改动树 / 全部改动 / 提交历史 / 对比页（右栏标签） |

> 对比页由 `@git-diff-view/react`（与内部项目 ucode 同一个组件）绘制，随包以懒加载分块
> `dist/client.diff.js` 交付；语法高亮接的是 DSH 自己的 shiki，配色映射到 `--dsw-alias-*`。
> 只读：能看到 status / diff / 提交历史，不提供提交或暂存写操作。

## 安装

在目标 DSH 的 profile 目录里安装：

```bash
cd ~/.dsh/profiles/web
npm install @easyx/dsh-plus
```

然后在 profile 的 `cordis.patch.yml` 里显式挂载（本包的 bundle patch 是 `[]`，不会自己产生 Loader 行）：

```yaml
- insert:
    - id: dsh-plus
      name: '@easyx/dsh-plus'
      config:
        relayUrl: 'https://relay.example.com'
        deviceName: 'home-server'
- id: connection
  config:
    trustedHosts: !!js [...ctx.webStartup.trustedHosts, 'relay.example.com']
```

启动 DSH，点 **左侧栏底部、账户行右侧的地球图标**打开「Relay 中继」配置弹窗，点「登录」，
用 relay 的客户端账号在授权页确认即可。

## 配置

| 字段 | 默认 | 说明 |
|---|---|---|
| `relayUrl` | `''` | relay **站点根**，如 `https://relay.example.com`（不是 `wss://…/tunnel`——那个端点随自研协议删除了） |
| `deviceKey` | `''` | 手工钉死的设备密钥（正常留空，走侧栏弹窗绑定） |
| `deviceName` | `''` | relay 日志里显示的名字 |
| `frpcPath` | `''` | frpc 二进制路径；留空时按包内 `assets/frpc/<os>-<arch>` → `PATH` 查找 |
| `frpcDir` | `''` | `frpc.toml` 存放目录，默认 `<DSH_HOME>/frp` |
| `diagnosticProbeRoute` | `false` | 注册 `GET /dsh-plus-probe`（不受 Host/Origin 栅栏保护，仅排障） |
| `commandFilesEnabled` | `true` | 是否把 `.agents` 下的 Markdown 注册成 `/` 斜杠命令（另有 6 个 `commandFiles*` 细项，见插件仓库 `docs/10`） |

> 完整字段与默认值以 `docs/02-代码现状核对.md` 的配置表为唯一出处。

## 注意

隧道打通等于目标机上的任意命令执行权，且 DSH 当前只有 owner 一种身份。**不要**把这个包发布到公共 registry 之外的不可信位置，也不要把设备密钥写进明文 patch。
