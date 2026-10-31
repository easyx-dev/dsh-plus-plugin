# 07 · relay 剪裁方案（基于 fsdx）

> 📌 **2026-10-31 补注**：文中的注册码表 / `/api/tunnel/enroll` / `tunnel:enroll` 均为历史方案，
> 已随「签发注册码」通道删除；relay 当前只保留设备码绑定（见伞仓库 `docs/02` §3.2）。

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
| admin 认证**服务** | `app/src/middleware/admin-auth.server.ts`（`resolveAdminAuthContext`） | 浏览器访问认证（第 ③ 层）。⚠️ **不是** `adminPermGuard`——那是挂在 SFn/路由上的 request middleware，Nitro 全局中间件里用不了 |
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
| 客户端前台（shadcn，`/`） | **`/` 路径要留给隧道流量**（见 §6 路径分流），不能与被转发的 DSH 冲突 |
| 业务示例（news / dict / i18n / AI） | 与隧道无关，可整体裁掉以缩小攻击面 |
| `client_*` 双端体系 | 你已确认「管理就行了」→ 只用 admin 体系 |

> **裁掉客户端前台是个安全收益**：减少公网可达的攻击面，也避免「relay 的 `/` 」与「被转发的 DSH `/` 」语义冲突。

---

## 4. 新增清单

### 4.1 目录结构（**已按实际实现更新**）

```
app/
├── server/                          # Nitro 目录（需 serverDir: "./server" 才被扫描）
│   ├── middleware/
│   │   ├── tunnel.ts                # 路径分流 + 第 ③ 层认证 + 转帧
│   │   └── security.ts              # 强制 HTTPS（RELAY_PUBLIC_ORIGIN 为 https 时）
│   ├── plugins/
│   │   └── security-headers.ts      # HSTS（仅 HTTPS 响应）
│   └── routes/
│       ├── tunnel.ts                # WS 端点 /tunnel（隧道接入，设备密钥认证）
│       └── api/
│           ├── remote.mux.ts        # 浏览器 WS 隧道（DSH 客户端写死的路径）
│           └── tunnel/
│               └── enroll.ts        # POST 设备注册（用注册码换密钥）
└── src/
    ├── tunnel/                      # 隧道核心
    │   ├── protocol.ts              # 帧编解码（与插件侧同源，必须同步）
    │   ├── registry.ts              # 在线隧道注册表（byDevice + byHost 双索引）
    │   ├── session.ts               # 一条隧道上的多路复用会话（流表/超时）
    │   ├── proxy.ts                 # 浏览器请求 → 帧；帧 → 响应；WS 升级协商
    │   ├── host.ts                  # adminBasePath() / classifyRequest()
    │   ├── infrastructure.ts        # 基础设施路径 + relay 自有端点清单
    │   ├── admin-auth.server.ts     # 第 ③ 层：校验 admin_token JWT
    │   └── types.ts
    ├── services/tunnel/
    │   ├── tunnel-device.server.ts  # 认证路径：注册码签发/换取/密钥校验
    │   ├── tunnel-device.schemas.ts # zod schema
    │   └── tunnel-admin.server.ts   # 管理路径：列表/统计/立即断开
    └── db/schema/
        ├── tunnel-device.ts         # 新增表
        └── tunnel-enroll-code.ts    # 新增表
```

> 设备管理**没有** `routes/api/tunnel/devices.ts`：它走 fsdx 的 Server Function 体系（`src/routes/admin/_admin/tunnel/-mods/tunnel.functions.ts`），由 `adminPermGuard` 保护。

### 4.2 数据表（**已按实际 schema 更新**）

```ts
// app/src/db/schema/tunnel-device.ts
export const tunnelDevice = pgTable("tunnel_device", {
  ...pk(),
  /** 设备名（人工可读，用于管理界面识别；不参与鉴权） */
  name: varchar({ length: 100 }).notNull(),
  /** 设备密钥哈希（sha256 十六进制，64 字符） */
  keyHash: varchar("key_hash", { length: 64 }).notNull(),
  /** 密钥指纹（前 16 位），日志中标识设备而不泄露密钥 */
  keyFingerprint: varchar("key_fingerprint", { length: 16 }).notNull(),
  /** 对外 authority；浏览器用它访问，注册后不可变 */
  publicHost: varchar("public_host", { length: 253 }).notNull(),
  platform: varchar({ length: 50 }),
  dshVersion: varchar({ length: 50 }),
  status: varchar({ length: 20 }).default("active").notNull(),  // active | disabled | revoked
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  lastSeenIp: varchar("last_seen_ip", { length: 64 }),
  ...timestamps(),
  ...softDelete(),
}, (table) => [
  // 一个 authority 只能属于一个设备；只约束未软删除的行，使吊销后可重新分配
  uniqueIndex("idx_tunnel_device_public_host")
    .on(table.publicHost)
    .where(sql`${table.deletedAt} is null`),
]);
```

**为什么用 sha256 而不是 bcrypt**：设备密钥是 32 字节随机值（高熵），没有字典攻击面；而隧道握手每次连接都要校验，需要廉价且恒定时间的比较。

```ts
// app/src/db/schema/tunnel-enroll-code.ts
export const tunnelEnrollCode = pgTable("tunnel_enroll_code", {
  ...pk(),
  codeHash: varchar("code_hash", { length: 64 }).notNull(),
  /** 预绑定的设备名（非空）；注册时以它为准，设备自报值不可信 */
  expectedName: varchar("expected_name", { length: 100 }).notNull(),
  /** 预绑定的 authority（非空）；注册后设备的 publicHost 即此值 */
  publicHost: varchar("public_host", { length: 253 }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  usedByDeviceId: uuid("used_by_device_id"),
  createdBy: uuid("created_by"),
  ...timestamps(),
  // 无软删除
});
```

> 注册码**短时有效（默认 15 分钟）+ 一次性**，并在签发时就**预绑定**设备名与 authority，因此它既是凭据也是授权范围。这样即使它落在目标机的 patch 文件里，泄漏窗口也极小，且用掉即废。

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
  serverDir: "./server",     // ⚠️ 必须显式打开：默认 false，不扫描目录 → 端点不会注册
})
```

> `serverDir` 是**容易漏的一行**：只开 `features.websocket` 时，`app/server/middleware/` 与 `app/server/plugins/` 不会被扫描，WS 分发中间件与 HSTS 插件都不会生效，症状是「插件一直重连、浏览器一直在连接中」，而构建完全成功、没有任何报错。

> Vite 插件的**内联选项优先级最高**，其次 Vite 配置的 `nitro` 键，最后 `nitro.config.ts`。dev 模式与 `rootDir` 由 Vite 推断，不可覆盖。

---

## 5. 两个端点的实现要点

### 5.1 隧道端点（hooks 在 `app/src/tunnel/websocket/tunnel.ts`，由 `server/middleware/websocket.ts` 分发）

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

**分流判据是路径，不是 Host**（见 §6）。实现落在 **Nitro 全局中间件** `app/server/middleware/tunnel.ts`，而**不是** TanStack Start 的 `requestMiddleware`——因为隧道分流必须覆盖所有请求（含静态资源与 WS 升级），而 Start 的 middleware 只挂在 Server Function / 路由上。

```ts
// app/server/middleware/tunnel.ts —— Nitro 全局中间件（实际实现的结构）
export default defineHandler(async (event) => {
  const url = new URL(event.req.url)

  if (isInfrastructurePath(url.pathname)) return          // /health、/metrics
  if (isRelayOwnedPath(url.pathname)) return              // /tunnel、/api/tunnel/enroll、/api/remote.mux
  if (isWebSocketUpgrade(event.req)) return               // 升级交给 WS 路由，否则真升级到不了
  if (classifyRequest(url.pathname) === "admin") return    // /dsh_relay/** → fsdx 自己处理

  // 到这里都是隧道流量（含 /）
  const admin = await verifyAdminCookie(event.req.headers.get("cookie"))  // 第 ③ 层
  if (admin === undefined) {
    // 相对路径即可（同源部署，无需知道对外域名）
    return new Response(null, { status: 302, headers: { location: `${adminBasePath()}/admin/login` } })
  }

  const tunnel = tunnelRegistry().findByHost(host)         // Host 只用来选设备
  if (tunnel === undefined) {
    return (await isRegisteredHost(host)) ? new Response("tunnel is offline", { status: 503 })
                                          : new Response("not found", { status: 404 })
  }

  return proxyRequest(tunnel.session, event.req, event.req.signal)
})
```

**四个必须遵守的点**：

1. **`Host` 原样转发**——DSH 的 cookie 绑定它，改写即认证断裂
2. **WS 升级要放行**——`/api/remote.mux` 的 101 必须透传。全局中间件也会看到升级请求，若不跳过，它会把 `/api/remote.mux` 当普通 GET 代理进隧道 → 症状是 UI 卡「连接中」
3. **relay 自有端点必须豁免**——`/tunnel`、`/api/tunnel/enroll`、`/api/remote.mux` 在根路径下（插件与 DSH 客户端按固定 URL 访问），转发进隧道只会得到上游 404
4. **无隧道区分 503/404**——已注册但离线给 503（稍后可能恢复），域名未注册给 404（不泄露本 relay 服务哪些域名）；都**不要挂起**

---

## 6. 单域名 + 路径前缀

relay 用一个进程、一个端口服务两种流量，**判据是路径**：

| 路径 | 流量 | 处理 |
|---|---|---|
| `/`、`/login`、`/devices`、`/admin/**` | relay 自己的页面 | TanStack Start（无 basepath） |
| `/d/<deviceId>/**` | 该设备的 DSH | 代理中间件（剥前缀转发） |
| `/tunnel`、`/api/tunnel/bind/*` | 插件端点 | WS 中间件分发 / Start Server Route |
| `/dsh_relay/**` | 旧地址 | 301/308 兼容跳转 |

> 📌 本节早期写的是「必须用独立域名 + Host 路由，不要用路径前缀」，后来改成「DSH 占根、relay 退到 `/dsh_relay`」；2026-10-31 起再进一步：**relay 自己占根，设备只占 `/d/<id>`**（DSH 的页面/资源/mux 都在该前缀内，relay 不需要 basepath）。完整说明见 [06-隧道协议 §7](./06-隧道协议.md)。

部署要求：

- **只需要一个域名**解析到 relay 服务器（不需要两个，也不需要多 SAN 证书）
- 该域名 **必须写进目标机 DSH 的 `trustedHosts`**，否则 `/api` 返回 403
- 没有管理端前缀，也没有 `RELAY_ADMIN_BASE`；`/dsh_relay/**` 只用于兼容旧链接

---

## 7. 部署增量

复用 fsdx 现有 Docker 流程，只需：

| 项 | 变化 |
|---|---|
| 环境变量 | 新增 `RELAY_PUBLIC_ORIGIN`（设 `https://` 才启用强制 HTTPS）、`RELAY_DEV_ALLOWED_HOSTS`（仅 dev）；HSTS 扩展项 `HSTS_INCLUDE_SUBDOMAINS` / `HSTS_PRELOAD`（无 `RELAY_ADMIN_BASE`） |
| 反向代理 | 需放行 WebSocket 升级（`/tunnel`、`/api/remote.mux`），且不要缓冲（除非你用 CDN） |
| 数据库 | 新增两张表（`tunnel_device`、`tunnel_enroll_code`），`runMigrations()` 自动应用 |
| 健康检查 | 现有 `/health` 保留（根路径）；建议追加隧道状态（在线设备数） |

> ⚠️ 早期版本这里曾列出 `TUNNEL_HOST`、`TUNNEL_LOGIN_ORIGIN`、`ENROLL_CODE_TTL_MINUTES`——**这三个变量在代码里完全不存在**（注册码 TTL 是常量 15 分钟 + 签发时按次传参），已删除。
>
> ⚠️ 若前面挂了 CDN/反代：**必须放行 WebSocket 升级**，且**不要缓冲**（流式响应与大文件会被破坏）。

---

## 8. 按阶段推进

| 阶段 | relay 侧工作 | 对应插件侧 | 状态 |
|---|---|---|---|
| **第 1b** | `features.websocket` + `serverDir` + `routes/tunnel.ts` + 内存注册表 + 代理中间件 | 出站隧道客户端 + framing 协商 | ✅ 已完成 |
| **第 2a** | 注册码换取流程（`/api/tunnel/enroll`）+ 凭据存 DSH | 启动时换取/读取 deviceKey | ✅ 已完成 |
| **第 2b** | 设备管理页（列表/停用/吊销/**立即断开**）+ 审计埋点 | — | ✅ 已完成 |
| **第 2c** | HTTPS/HSTS 强制、路径分类 | — | ✅ 已完成 |

> 注：`nitro({ features: { websocket: true } })` **必须同时设 `serverDir: "./server"`**——后者默认 `false`（不扫描目录），只开 `features.websocket` 的话 `app/server/middleware/websocket.ts` 不会被加载，升级请求无人分发。
