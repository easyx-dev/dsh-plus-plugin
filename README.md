# dsh-plus

为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）开发的**私人专用公网访问插件**：把不在身边的机器/服务器上的 DSH，通过自建 relay 暴露到公网，让你能从任意浏览器远程操控它。

> ⚠️ **先读这里**：隧道打通 = 目标机上的任意命令执行权（DSH 当前只有 owner 一种身份）。这不是缺陷，是本方案的既定前提。详见 [docs/04-风险与运维.md](docs/04-风险与运维.md)。

## 文档

从 [docs/README.md](docs/README.md) 开始。全部设计依据与**实测证据**在 [docs/02-验证记录.md](docs/02-验证记录.md)。

## 目录结构

```
docs/                      方案、验证证据、实施计划、风险、工程约定
packages/dsh-remote/       插件包（TS）
probe/                     非破坏性验证脚本与 overlay
```

## 快速开始

```bash
# 1) 构建插件
npm --prefix packages/dsh-remote install
npm --prefix packages/dsh-remote run build

# 2) 第 0 步验证（隔离 DSH_HOME，不触碰 ~/.dsh）
sh probe/verify-step0.sh
```

预期输出末尾为 `verify-step0: PASS`。

## 当前进度

| 阶段 | 内容 | 状态 |
|---|---|---|
| 第 0 步 | 骨架 + 装载/端口/Host 验证 | ✅ 已通过（6/6 检查） |
| 第 1 步 | 隧道 MVP（HTTP + WS 流式转发） | ⏳ 待开始 |
| 第 2 步 | 硬化（HTTPS/HSTS、审计、断线止损） | ⏳ 待开始 |

## 核心机制（一句话）

隧道只转发字节，**认证完全复用 DSH 原生链**：公网域名写进 `trustedHosts` + 原样透传 `Host` 头，DSH 的 token → cookie → `/api` 认证就整条自动工作，插件无需任何认证代码。

## 关于私有性

「私人专属」靠**分发控制**实现，不靠代码。DSH 插件在宿主机进程内运行、**无沙箱**，安装即完全信任。因此**不要**把这个包发布到公共 registry。
