# @easyx/dsh-plus

为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）开发的私人专用公网访问插件：
把不在身边的机器/服务器上的 DSH，通过自建 relay 暴露到公网，让你能从任意浏览器远程操控它。

本包由一个插件主入口和两个内部模块组成（模块不单独发布，构建时打进本包）：

| 模块 | 作用 |
|---|---|
| `remote` | 出站隧道 + Relay 设备绑定设置页 |
| `git-diff` | 右栏 Git 改动树 / 提交历史 / 对比标签页 |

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
        relayUrl: 'wss://relay.example.com/tunnel'
        deviceName: 'home-server'
- id: connection
  config:
    trustedHosts: !!js [...ctx.webStartup.trustedHosts, 'relay.example.com']
```

启动 DSH，在 **设置 →「Relay 中继」** 里点「登录」，用 relay 的客户端账号在授权页确认即可。

## 配置

字段保持扁平，与旧版一致：

| 字段 | 默认 | 说明 |
|---|---|---|
| `relayUrl` | `''` | relay 隧道端点，如 `wss://relay.example.com/tunnel` |
| `deviceKey` | `''` | 手工钉死的设备密钥（正常留空，走设置页绑定） |
| `deviceName` | `''` | relay 日志里显示的名字 |
| `framing` | `auto` | `auto` / `hybrid` / `json` |
| `credentialCarrier` | `header` | `header` / `subprotocol` |
| `diagnosticProbeRoute` | `false` | 注册 `GET /dsh-plus-probe`（不受 Host/Origin 栅栏保护，仅排障） |
| `gitEnabled` | `true` | 是否允许浏览器面板读取本机 Git 仓库 |
| `gitTimeoutMs` | `10000` | 单条 git 命令的超时 |

## 注意

隧道打通等于目标机上的任意命令执行权，且 DSH 当前只有 owner 一种身份。**不要**把这个包发布到公共 registry 之外的不可信位置，也不要把设备密钥写进明文 patch。
