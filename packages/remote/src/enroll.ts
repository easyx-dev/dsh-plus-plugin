/**
 * 设备凭据的存取：把 relay 颁发的设备密钥放进 DSH 官方凭据库。
 *
 * ## 为什么不在配置里写死密钥
 *
 * 目标机的 patch 文件是明文。把长期密钥写进去意味着「一份可复用的凭据长期躺在
 * 磁盘上」，而且人工复制粘贴容易出错。
 *
 * ## 密钥从哪来
 *
 * 只有一条路径：用户在 DSH 设置页点「登录」，在 relay 页面上用**客户端账号**
 * 登录并授权，插件从 relay 领取一次性颁发的设备密钥（见 `bind.ts` 与
 * `settings-routes.ts`）。目标机因此从不接触 relay 账号密码。
 *
 * ## 为什么存进 ctx.credentials 而不是自己写文件
 *
 * `ctx.credentials` 是 DSH 官方的凭据存储：加密落盘、`modifyRecord` 是唯一写路径
 * 且跨进程互斥（避免两个进程同时写入导致密钥漂移）。自己写文件既更差也不必要。
 *
 * ## 读取优先级（见 `index.ts` 的启动路径）
 *
 *   1. 配置里的 `deviceKey`（手工钉死，应急用）
 *   2. 凭据库（正常路径，零网络开销）
 *   3. 都没有 → 隧道不拨号，设置页提示用户去登录
 */

import { credentialKey } from '@deepseek-ai/dsh-credentials'
import type { Context } from '@deepseek-ai/cordis'

/** 凭据库中的键：`dsh-plus/device`。 */
export const DEVICE_CREDENTIAL_KEY = credentialKey('dsh-plus', 'device')

/** 存进凭据库的记录形状（只有本插件能解释这个 payload）。 */
interface StoredDeviceCredential {
  readonly deviceId: string
  readonly deviceKey: string
  /**
   * 绑定该设备时使用的 relay 地址。
   *
   * 一并存下来，是为了让「先在设置页里填域名并绑定」这条路径**无需改配置**：
   * 绑定成功后隧道可以直接用这个地址拨号（`config.relayUrl` 为空也能工作）。
   */
  readonly relayUrl?: string
}

/** 凭据解析结果。 */
export type CredentialOutcome =
  | { readonly kind: 'existing'; readonly deviceKey: string; readonly deviceId: string }
  | { readonly kind: 'none' }

/**
 * 从凭据记录中安全地取出设备密钥。
 *
 * 记录是持久化数据，可能被外部改动，因此逐字段校验而不是断言。
 *
 * @param record - 凭据库返回的记录。
 * @returns 解析出的凭据，或 undefined。
 */
function readStored(
  record: { kind: string; payload: unknown } | undefined,
): StoredDeviceCredential | undefined {
  if (record === undefined || record.kind !== 'grant') return undefined
  const payload = record.payload as Partial<StoredDeviceCredential> | null
  if (payload === null || typeof payload !== 'object') return undefined
  if (typeof payload.deviceKey !== 'string' || payload.deviceKey === '') return undefined
  if (typeof payload.deviceId !== 'string' || payload.deviceId === '') return undefined
  return {
    deviceId: payload.deviceId,
    deviceKey: payload.deviceKey,
    ...(typeof payload.relayUrl === 'string' ? { relayUrl: payload.relayUrl } : {}),
  }
}

/**
 * 读取已存储的设备凭据。
 *
 * @param ctx - 插件上下文（需注入 `credentials`）。
 * @returns 已存储的凭据，或 undefined。
 */
export async function readDeviceCredential(
  ctx: Context,
): Promise<StoredDeviceCredential | undefined> {
  return readStored(
    (await ctx.credentials.readRecord(DEVICE_CREDENTIAL_KEY)) as
      | { kind: string; payload: unknown }
      | undefined,
  )
}

/**
 * 取得可用的设备密钥。
 *
 * @param ctx - 插件上下文（需注入 `credentials`）。
 * @returns `existing`（凭据库里有）或 `none`（还没有，需要用户去设置页绑定）。
 */
export async function resolveStoredCredential(ctx: Context): Promise<CredentialOutcome> {
  const stored = await readDeviceCredential(ctx)
  if (stored === undefined) return { kind: 'none' }
  return { kind: 'existing', deviceKey: stored.deviceKey, deviceId: stored.deviceId }
}

/**
 * 读取已存凭据里记录的 relay 地址。
 *
 * 供启动路径在 `config.relayUrl` 为空时回退——用户可能只用了设置页绑定，
 * 从未编辑过配置文件。
 *
 * @param ctx - 插件上下文。
 * @returns relay 地址，或 undefined。
 */
export async function readStoredRelayUrl(ctx: Context): Promise<string | undefined> {
  const stored = await readDeviceCredential(ctx)
  const value = stored?.relayUrl
  return value === undefined || value === '' ? undefined : value
}

/**
 * 存入一份设备凭据（绑定流程拿到密钥后调用）。
 *
 * @param ctx - 插件上下文（需注入 `credentials`）。
 * @param deviceId - relay 分配的设备主键。
 * @param deviceKey - 设备密钥明文（仅此一次可得）。
 * @param relayUrl - 绑定该设备时使用的 relay 地址。
 */
export async function storeDeviceCredential(
  ctx: Context,
  deviceId: string,
  deviceKey: string,
  relayUrl?: string,
): Promise<void> {
  await ctx.credentials.modifyRecord(DEVICE_CREDENTIAL_KEY, async () => ({
    kind: 'grant',
    payload: {
      deviceId,
      deviceKey,
      ...(relayUrl === undefined || relayUrl === '' ? {} : { relayUrl }),
    } satisfies StoredDeviceCredential,
  }))
}

/**
 * 清除已存储的设备凭据（换绑或吊销后使用）。
 *
 * 只影响本机：relay 上的设备记录与归属不动，设备本身仍然有效——
 * 「本机不再拨号」与「relay 吊销设备」是两件事。
 *
 * @param ctx - 插件上下文。
 */
export async function clearDeviceCredential(ctx: Context): Promise<void> {
  await ctx.credentials.deleteRecord(DEVICE_CREDENTIAL_KEY)
}
/**
 * 凭据库中的键：`dsh-plus/installation`。与设备凭据**分开存**，
 * 因此解除绑定不会连带删掉它——重绑时仍能认出「还是这台机器」。
 */
export const INSTALLATION_KEY = credentialKey('dsh-plus', 'installation')

/**
 * 读取本机的安装标识；不存在时生成一个并持久化。
 *
 * ## 为什么需要它
 *
 * 没有它时，每次重新绑定都会在 relay 上新建一台设备（新 UUID），于是
 * `/d/<id>/` 地址会变、管理端也堆出一串同名的幽灵设备。
 *
 * ## 为什么不用硬件指纹
 *
 * 指纹会随网卡/容器/迁移而变，却不会在「机器转手或重装」时变，语义正好相反；
 * 而且硬件 UUID 发给服务端长期保存属于不可撤销的隐私标签。
 * 随机 UUID + 我们自己控制的存储，稳定性与「删了就是新设备」都成立。
 *
 * @param ctx - 插件上下文。
 * @returns 稳定的安装标识（UUID）。
 */
export async function resolveInstallationId(ctx: Context): Promise<string> {
  const existing = await ctx.credentials.readRecord(INSTALLATION_KEY)
  if (existing !== undefined && existing.kind === 'grant') {
    const payload = existing.payload as { installationId?: unknown } | null
    if (
      payload !== null &&
      typeof payload === 'object' &&
      typeof payload.installationId === 'string' &&
      payload.installationId !== ''
    ) {
      return payload.installationId
    }
  }

  const installationId = crypto.randomUUID()
  await ctx.credentials.modifyRecord(INSTALLATION_KEY, async () => ({
    kind: 'grant',
    payload: { version: 1, installationId, createdAt: new Date().toISOString() },
  }))
  return installationId
}
