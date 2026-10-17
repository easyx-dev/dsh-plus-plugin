# dsh-plus

为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）开发的**私人专用公网访问插件**：把不在身边的机器/服务器上的 DSH，通过自建 relay 暴露到公网，让你能从任意浏览器远程操控它。

> ⚠️ **先读这里**：隧道打通 = 目标机上的任意命令执行权（DSH 当前只有 owner 一种身份）。这不是缺陷，是本方案的既定前提。详见 [docs/04-风险与运维.md](docs/04-风险与运维.md)。

## 文档

从 [docs/README.md](docs/README.md) 开始。全部设计依据与**实测证据**在 [docs/02-验证记录.md](docs/02-验证记录.md)。

上线部署见 [docs/08-部署与生产配置.md](docs/08-部署与生产配置.md)（含公网验证清单与症状速查）。

## 目录结构

```
docs/                      方案、验证证据、实施计划、风险、工程约定、隧道协议
packages/dsh-remote/       插件包（TS）：协议 + 上游转发
probe/                     非破坏性验证脚本与 overlay
```

## 快速开始

```bash
# 1) 构建插件
npm --prefix packages/dsh-remote install
npm --prefix packages/dsh-remote run build

# 静态检查：脚本自身的低级错误
sh probe/verify-shell-ports.sh    # $var 后紧跟多字节字符会被 bash 吸进变量名

# 2) 第 0 步验证：装载 / 端口 / Host（隔离 DSH_HOME，不触碰 ~/.dsh）
sh probe/verify-step0.sh

# 3) 第 1a 步验证：HTTP 全链路 + token 兑换 + WS 101 升级
sh probe/verify-step1-upstream.sh

# 4) 第 1b 步验证（三层，共 47 项检查）
sh probe/verify-step1b-tunnel.sh   # 帧编解码与流转（mock socket，双 framing）
sh probe/verify-step1b-ws.sh       # 真实 TCP 握手、凭据载体、二进制完整性
sh probe/verify-step1b-plugin.sh   # 插件装配：真实 DSH + 真实 relay

# 5) 第 2a 步端到端：插件 ↔ relay ↔ 浏览器（需先构建 ../dsh-plus-relay）
sh probe/verify-step2a-e2e.sh      # 三层认证 + HTTP 经隧道
sh probe/verify-step2a-enroll.sh   # 注册码换取设备密钥 + 重启复用
sh probe/verify-step2a-mux.sh      # 浏览器 WebSocket 经隧道升级到真实 DSH

# 6) 第 2b 步：设备管理安全语义（停用/吊销/立即断开/权限闸门）
sh probe/verify-step2b-admin.sh

# 7) 第 2c 步：硬化（强制 HTTPS/HSTS、Host 三态分类）
sh probe/verify-step2c-hardening.sh

# 8) 打包产物验证（files 字段漏列会导致「装了但加载不了」）
sh probe/verify-package.sh

# 9) 线协议同步（插件与 relay 各有一份 protocol.ts，必须同时改）
sh probe/verify-protocol-sync.sh

# 10) 部署形态：装进 profile 目录后按包名装载（生产的实际形态）
sh probe/verify-deploy-byname.sh
```

各脚本预期输出末尾均为 `... PASS`。

## 当前进度

| 阶段 | 内容 | 状态 |
|---|---|---|
| 第 0 步 | 骨架 + 装载/端口/Host 验证 | ✅ 6/6 通过 |
| 第 1a 步 | 隧道核心（协议 + 上游转发，含 WS 升级） | ✅ 11/11 通过 |
| 第 1b 步 | 出站隧道客户端（混合帧 + 真实 WS 传输 + 重连） | ✅ 47/47 通过（三层） |
| 第 2a 步 | relay 剪裁（fsdx）+ 注册码换取 + 三层认证 | ✅ 12/12 通过（端到端） |
| 第 2b 步 | 设备管理（列表/停用/吊销/立即断开）+ 审计 | ✅ 20/20 通过 |
| 第 2c 步 | 硬化（强制 HTTPS/HSTS、Host 三态分类） | ✅ 10/10 通过 |

## 方案要点

- **帧协议**：控制帧走 JSON 文本（可读），数据帧走二进制（省 ~33% 开销），可切 `json` 模式排查 → [06-隧道协议](docs/06-隧道协议.md)
- **三层认证**：设备注册（一次性注册码）→ 隧道接入认证（长期密钥）→ 浏览器访问认证（relay 的 admin 登录）
- **relay**：基于 [fsdx](https://github.com/easyx-dev/fsdx) 剪裁；Nitro 3 原生支持 WebSocket，无需引入新框架 → [07-relay-剪裁方案](docs/07-relay-剪裁方案.md)

## 核心机制（一句话）

隧道只转发字节，**认证完全复用 DSH 原生链**：公网域名写进 `trustedHosts` + 原样透传 `Host` 头，DSH 的 token → cookie → `/api` 认证就整条自动工作，插件无需任何认证代码。

## 关于私有性

「私人专属」靠**分发控制**实现，不靠代码。DSH 插件在宿主机进程内运行、**无沙箱**，安装即完全信任。因此**不要**把这个包发布到公共 registry。
