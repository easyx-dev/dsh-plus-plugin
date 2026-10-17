# 07 · relay 剪裁方案（基于 fsdx）

relay 是你的公网服务器上的服务，负责三件事：**认证浏览器**、**维持到目标机的出站隧道**、**字节转发**。

本文说明如何基于 [`easyx-dev/fsdx`](https://github.com/easyx-dev/fsdx) 剪裁实现，以及**复用什么、新增什么、不碰什么**。

---

## 1. 决定性事实：fsdx 底座已支持 WebSocket

我克隆并核实了 fsdx 仓库：

| 发现 | 说明 |
|---|---|
| **框架零 WebSocket 代码** | `app/` 与 `packages/` 中无任何 WS/upgrade 相关实现；框架只用了 SSE |
| **但底座已具备** | `pnpm-lock.yaml` 中已有 `crossws@0.4.15`、`srvx@1.0.5`（Nitro 3 的 WS 引擎） |
| **Nitro 3 原生支持** | 官方文档：`features: { websocket: true }` + `defineWebSocketHandler` |
| **标准做法** | WS handler 与普通路由同样的文件路由；`upgrade` 钩子专用于**认证** |

**结论：不需要引入新框架，只需开启一个 feature flag 并新增一个 WS route 文件。**

---

## 2. 复用清单（不重写）

| 复用 | fsdx 中的位置 | 用途 |
|---|---|---|
| Nitro 3 + `features.websocket` | `app/vite.config.ts`（`nitro()` 插件） | 隧道 WS 端点 |
| `defineWebSocketHandler` 的 `upgrade` 钩子 | — | 隧道接入认证（第 ② 层） |
| JWT（jose） | `app/src/shared-services/jwt/index.ts` | 签发/校验；**可直接复用 `signToken`/`verifyToken`** |
| admin 认证中间件 | `app/src/middleware/admin-auth.ts`（`adminPermGuard`） | 浏览器访问认证（第 ③ 层） |
| Cookie 约定 | `app/src/constants/cookie-names.ts`（`admin_token`） | 浏览器会话 |
| Drizzle + PostgreSQL | `app/src/db/`（schema/迁移） | 设备表、审计 |
| 表结构通用列 | `app/src/db/schema/columns.ts`（`pk`/`timestamps`/`softDelete`） | 新表直接套用 |
| 审计表 | `app/src/db/schema/operation-log.ts` | 复用 `module`/`action`/`targetType` 约定 |
| pino 日志 | `app/src/shared-services/logger` | 结构化日志 |
| 请求上下文 | `app/src/middleware/request-id.ts` | 全链路 `requestId` |
| Server Route 范式 | `app/src/routes/api/metrics.tsx` | 新增注册/管理端点的写法参考 |
| Docker / CI / 迁移 | `Dockerfile`、`app/src/bootstrap.ts`（`runMigrations`） | 部署与启动 |

**特别注意**：`app/src/bootstrap.ts` 的 `runMigrations()` 是 **fail-fast**（迁移失败即启动失败），新表加入后照常生效，无需改启动流程。

---

## 3. 不碰清单

| 不碰 | 原因 |
|---|---|
| 管理端 UI（Ant Design，`/admin`） | relay 只需一个「设备管理」页，其余与隧道无关 |
| 客户端前台（shadcn，`/`） | **`/` 路径要留给隧道流量**（见 §6 域名分离），不能与被转发的 DSH 冲突 |
| 业务示例（news / dict / i18n / AI） | 与隧道无关，可整体裁掉以缩小攻击面 |
| `client_*` 双端体系 | 你已确认「管理就行了」→ 只用 admin 体系 |

> **裁掉客户端前台是个安全收益**：减少公网可达的攻击面，也避免「relay 的 `/` 」与「被转发的 DSH `/` 」语义冲突。

---

## 4. 新增清单

### 4.1 目录结构

```
app/src/
├── routes/
│   ├── tunnel.ts                    # 新增：WS 端点 /tunnel（隧道接入）
│   └── api/
│       └── tunnel/
│           ├── enroll.ts            # 新增：POST 设备注册（用注册码换密钥）
│           └── devices.ts           # 新增：设备列表/停用/吊销/断开（admin 鉴权）
├── tunnel/                          # 新增：隧道核心
│   ├── protocol.ts                  # 帧编解码（与插件侧对称）
│   ├── registry.ts                  # 在线隧道注册表（deviceId → peer）
│   ├── proxy.ts                     # 浏览器请求 → 帧；帧 → 浏览器响应
│   └── types.ts
├── services/
│   └── tunnel/
│       ├── device.service.ts        # 设备增删改查 + 密钥哈希
│       └── enroll.service.ts        # 注册码生成/校验/消费
└── db/schema/
    ├── tunnel-device.ts             # 新增表
    └── tunnel-enroll-code.ts        # 新增表
```

### 4.2 数据表（沿用 fsdx 的列片段约定）

```ts
// app/src/db/schema/tunnel-device.ts
import { boolean, pgTable, timestamp, varchar } from "drizzle-orm/pg-core";
import { pk, softDelete, timestamps } from "./columns";

export const tunnelDevice = pgTable("tunnel_device", {
  ...pk(),
  /** 设备名（人工可读，用于管理界面识别） */
  name: varchar({ length: 100 }).notNull(),
  /** 设备密钥哈希（bcrypt 或 sha256；明文仅在注册时返回一次） */
  keyHash: varchar("key_hash", { length: 255 }).notNull(),
  /** 密钥指纹（前 8 位），用于日志中标识设备而不泄露密钥 */
  keyFingerprint: varchar("key_fingerprint", { length: 16 }).notNull(),
  platform: varchar({ length: 50 }),
  dshVersion: varchar({ length: 50 }),
  status: varchar({ length: 20 }).default("active").notNull(),  // active | disabled | revoked
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  lastSeenIp: varchar("last_seen_ip", { length: 64 }),
  ...timestamps(),
  ...softDelete(),
});
```

```ts
// app/src/db/schema/tunnel-enroll-code.ts
export const tunnelEnrollCode = pgTable("tunnel_enroll_code", {
  ...pk(),
  /** 注册码哈希（明文只在生成时显示一次） */
  codeHash: varchar("code_hash", { length: 255 }).notNull(),
  /** 限定的设备名；注册时必须匹配 */
  expectedName: varchar("expected_name", { length: 100 }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  usedByDeviceId: uuid("used_by_device_id"),
  createdBy: uuid("created_by"),
  ...timestamps(),
});
```

> 注册码**短时有效（建议 15 分钟）+ 一次性**。这样即使它落在目标机的 patch 文件里，泄漏窗口也极小，且用掉即废。

### 4.3 隧道注册表

```ts
// app/src/tunnel/registry.ts —— 内存态：在线隧道（重启即清空，符合「断开即失效」语义）
interface LiveTunnel {
  deviceId: string
  peer: Peer
  connectedAt: number
  remoteAddress?: string
}
const tunnels = new Map<string, LiveTunnel>()   // deviceId → tunnel
```

**关键**：注册表**只在内存**，不持久化。relay 重启 = 所有隧道断开 = 访问立即失效。这正是 [04-风险与运维](./04-风险与运维.md) 说的「切断隧道是唯一止损手段」，且是自然属性。

### 4.4 配置落点

```ts
// app/vite.config.ts —— nitro() 接受内联配置
nitro({
  features: { websocket: true },
})
```

或新建 `app/nitro.config.ts`：

```ts
import { defineConfig } from "nitro";
export default defineConfig({
  features: { websocket: true },
});
```

> Vite 插件的**内联选项优先级最高**，其次 Vite 配置的 `nitro` 键，最后 `nitro.config.ts`。dev 模式与 `rootDir` 由 Vite 推断，不可覆盖。

---

## 5. 两个端点的实现要点

### 5.1 隧道端点 `app/src/routes/tunnel.ts`

```ts
import { defineWebSocketHandler } from "nitro";

export default defineWebSocketHandler({
  async upgrade(request) {
    // 第 ② 层：设备认证
    const token = bearerFrom(request) ?? subprotocolFrom(request)
    if (token === undefined) throw new Response("missing credential", { status: 401 })
    const device = await verifyDeviceToken(token)        // 查表 + 校验哈希 + status === 'active'
    if (device === null) throw new Response("unauthorized", { status: 401 })
    return { context: { deviceId: device.id } }          // → peer.context.deviceId
  },
  open(peer) {
    registry.attach(peer.context.deviceId, peer)         // 注册在线隧道
    // 发 hello/welcome 协商 framing（见 docs/06 §3）
  },
  message(peer, message) {
    registry.route(peer.context.deviceId, message)       // 帧 → proxy → 浏览器响应
  },
  close(peer) {
    registry.detach(peer.context.deviceId)
  },
})
```

**认证凭据的两种载体**（两条都接受，见 [02](./02-验证记录.md) V9）：

1. `Authorization: Bearer <deviceKey>` —— 首选（语义正确）
2. `Sec-WebSocket-Protocol: dsh-tunnel.v1, auth.<base64url(deviceKey)>` —— 兜底（标准字段，无扩展依赖）

> ⚠️ Nitro 的 `upgrade` 钩子表明确说「**Throw a `Response` to reject the upgrade**」。这是唯一能自定义拒绝逻辑的地方，务必用它，不要靠 `open` 之后再关。

### 5.2 浏览器代理中间件（第 ③ 层 + 转发）

需要拦在**所有请求之前**，按 `Host` 分流：

```ts
// app/src/start.ts —— requestMiddleware 追加（在 requestId 之后、业务之前）
const tunnelProxy = createMiddleware().server(async ({ request, next }) => {
  const host = new URL(request.url).host
  if (!isTunnelHost(host)) return next()                 // relay.example → fsdx 应用

  // 第 ③ 层：admin 认证
  const admin = await resolveAdminAuthContext(getCookie(COOKIE_NAMES.ADMIN_TOKEN))
  if (admin === null) {
    return new Response(null, { status: 302, headers: { location: loginUrl(host) } })
  }

  // 有在线隧道？
  const tunnel = registry.byHost(host)
  if (tunnel === undefined) return new Response("no tunnel", { status: 503 })

  return proxyThroughTunnel(tunnel, request)             // 普通 HTTP → 帧；WS 升级 → upgrade 帧
})
```

**三个必须遵守的点**：

1. **`Host` 原样转发**（`dev.example`）——DSH 的 cookie 绑定它，改写即认证断裂
2. **WS 升级要转发**——`/api/remote.mux` 的 101 必须透传，否则 UI 卡「连接中」
3. **无隧道返回 503**，不要挂起（挂起会表现成「一直加载」，掩盖问题）

---

## 6. 域名分离（必须）

relay 同时服务两种流量，**必须用独立域名 + Host 路由**：

| 域名 | 流量 | 处理 |
|---|---|---|
| `relay.example` | 管理界面、注册、健康检查 | fsdx 应用本身 |
| `dev.example` | 全部转发进隧道 | 代理中间件 |

**不要用路径前缀**（如 `relay.example/dev/`）：DSH 前端会生成 `/api/...` 这类**绝对路径**，挂在 `/prefix/` 下会全部 404。

部署要求：

- 两个域名都解析到 relay 服务器（A 记录或 CNAME）
- TLS 证书覆盖两个域名（多 SAN 或泛域名）
- `dev.example` **必须写进目标机 DSH 的 `trustedHosts`**，否则 `/api` 返回 403

---

## 7. 部署增量

复用 fsdx 现有 Docker 流程，只需：

| 项 | 变化 |
|---|---|
| 环境变量 | 新增 `TUNNEL_HOST`（`dev.example`）、`TUNNEL_LOGIN_ORIGIN`、`ENROLL_CODE_TTL_MINUTES`（默认 15） |
| 反向代理 | **无需**额外配置——relay 自己处理两个域名（除非你用 CDN，那需要放行 WS 升级） |
| 数据库 | 新增两张表，`runMigrations()` 自动应用 |
| 健康检查 | 现有 `/health` 保留；建议追加隧道状态（在线设备数） |

> ⚠️ 若前面挂了 CDN/反代：**必须放行 WebSocket 升级**，且**不要缓冲**（流式响应与大文件会被破坏）。最省事的做法是让 `dev.example` 直连 relay，不过 CDN。

---

## 8. 按阶段推进

| 阶段 | relay 侧工作 | 对应插件侧 |
|---|---|---|
| **第 1b** | `features.websocket` + `routes/tunnel.ts` + 内存注册表 + 代理中间件 + 手动插入一条设备记录 | 出站隧道客户端 + framing 协商 |
| **第 2a** | 注册码换取流程（`/api/tunnel/enroll`）+ 凭据存 DSH | 启动时换取/读取 deviceKey |
| **第 2b** | 设备管理页（列表/停用/吊销/**立即断开**）+ 审计埋点 | — |
| **第 2c** | HTTPS/HSTS 强制、CDN 放行 WS 校验 | — |

**第 1b 阶段可以先用「手动往表里插一条设备记录」来打通链路**，把注册码流程留到 2a——这样隧道能否跑通与注册流程解耦，排查更快。
