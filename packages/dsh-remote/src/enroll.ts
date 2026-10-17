/**
 * 设备注册：用一次性注册码换取长期设备密钥，并存进 DSH 凭据库。
 *
 * ## 为什么不在配置里写死密钥
 *
 * 目标机的 patch 文件是明文。把长期密钥写进去意味着「一份可复用的凭据长期躺在
 * 磁盘上」，而且人工复制粘贴容易出错。注册码是**一次性、短时**的，用它换取密钥后
 * 注册码即作废（见 dsh-plus/docs/06-隧道协议.md §5）。
 *
 * ## 为什么存进 ctx.credentials 而不是自己写文件
 *
 * `ctx.credentials` 是 DSH 官方的凭据存储：加密落盘、`modifyRecord` 是唯一写路径
 * 且跨进程互斥（避免两个进程同时换取导致密钥漂移）。自己写文件既更差也不必要。
 *
 * ## 换取流程
 *
 *   1. 读凭据库；已有 deviceKey 就直接用（正常启动路径，零网络开销）
 *   2. 没有则用配置里的 enrollCode 调 relay 换取
 *   3. 换取成功 → 写入凭据库；之后即使还配着 enrollCode 也不会再换
 *   4. 换取失败 → 上报原因，让隧道以「无凭据」状态重试（relay 会拒绝，日志可见）
 */

import { credentialKey } from '@deepseek-ai/dsh-credentials'
import type { Context } from '@deepseek-ai/cordis'

/** 凭据库中的键：`dsh-remote/device`。 */
export const DEVICE_CREDENTIAL_KEY = credentialKey('dsh-remote', 'device')

/** 存进凭据库的记录形状（只有本插件能解释这个 payload）。 */
interface StoredDeviceCredential {
  readonly deviceId: string
  readonly deviceKey: string
  readonly publicHost?: string
}

/** relay 换取接口的响应。 */
interface EnrollResponse {
  readonly deviceId?: unknown
  readonly deviceKey?: unknown
  readonly publicHost?: unknown
  readonly error?: unknown
}

/** 换取结果。 */
export type EnrollOutcome =
  | { readonly kind: 'existing'; readonly deviceKey: string; readonly deviceId: string }
  | { readonly kind: 'enrolled'; readonly deviceKey: string; readonly deviceId: string }
  | { readonly kind: 'none' }
  | { readonly kind: 'failed'; readonly reason: string }

/**
 * 从凭据记录中安全地取出设备密钥。
 *
 * 记录是持久化数据，可能来自旧版本或被外部改动，因此逐字段校验而不是断言。
 *
 * @param record - 凭据库返回的记录。
 * @returns 解析出的凭据，或 undefined。
 */
async function readStored(
  record: { kind: string; payload: unknown } | undefined,
): Promise<StoredDeviceCredential | undefined> {
  if (record === undefined || record.kind !== 'grant') return undefined
  const payload = record.payload as Partial<StoredDeviceCredential> | null
  if (payload === null || typeof payload !== 'object') return undefined
  if (typeof payload.deviceKey !== 'string' || payload.deviceKey === '') return undefined
  if (typeof payload.deviceId !== 'string' || payload.deviceId === '') return undefined
  return {
    deviceId: payload.deviceId,
    deviceKey: payload.deviceKey,
    ...(typeof payload.publicHost === 'string' ? { publicHost: payload.publicHost } : {}),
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
  const record = await ctx.credentials.readRecord(DEVICE_CREDENTIAL_KEY)
  return readStored(record as { kind: string; payload: unknown } | undefined)
}

/**
 * 用注册码换取设备密钥。
 *
 * @param relayUrl - relay 地址（http/https；内部会转成 enroll 端点）。
 * @param enrollCode - 一次性注册码。
 * @param identity - 上报给 relay 的识别信息（仅用于展示与审计）。
 * @returns relay 返回的凭据。
 * @throws 当网络失败或 relay 拒绝时抛出带原因的 Error。
 */
async function exchangeCode(
  relayUrl: string,
  enrollCode: string,
  identity: { deviceName?: string; platform?: string; dshVersion?: string },
): Promise<{ deviceId: string; deviceKey: string; publicHost?: string }> {
  // relay 的隧道端点可能是 ws(s)://，换取接口走 http(s)://，因此统一换 scheme。
  const base = relayUrl.replace(/^ws:/u, 'http:').replace(/^wss:/u, 'https:')
  const endpoint = new URL('/api/tunnel/enroll', base)

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      code: enrollCode,
      ...(identity.deviceName === undefined ? {} : { deviceName: identity.deviceName }),
      platform: identity.platform ?? process.platform,
      ...(identity.dshVersion === undefined ? {} : { dshVersion: identity.dshVersion }),
    }),
    signal: AbortSignal.timeout(20_000),
  })

  if (!response.ok) {
    // 401 是「注册码无效/已用/过期」的统一回答（relay 刻意不区分，避免成为探测器）。
    const detail = response.status === 401 ? '注册码无效、已使用或已过期' : `HTTP ${String(response.status)}`
    throw new Error(detail)
  }

  const body = (await response.json()) as EnrollResponse
  if (typeof body.deviceKey !== 'string' || typeof body.deviceId !== 'string') {
    throw new Error('relay 响应缺少 deviceId/deviceKey')
  }
  return {
    deviceId: body.deviceId,
    deviceKey: body.deviceKey,
    ...(typeof body.publicHost === 'string' ? { publicHost: body.publicHost } : {}),
  }
}

/**
 * 取得可用的设备密钥：优先用已存储的，其次用注册码换取。
 *
 * @param ctx - 插件上下文（需注入 `credentials`）。
 * @param options - relay 地址、可选注册码与识别信息。
 * @returns 换取结果；`none` 表示既没有存储也没有注册码。
 */
export async function resolveDeviceCredential(
  ctx: Context,
  options: {
    readonly relayUrl: string
    readonly enrollCode: string
    readonly deviceName?: string
    readonly dshVersion?: string
  },
): Promise<EnrollOutcome> {
  // 1) 已存储的直接用：正常启动路径，不产生网络请求。
  const stored = await readDeviceCredential(ctx)
  if (stored !== undefined) {
    return { kind: 'existing', deviceKey: stored.deviceKey, deviceId: stored.deviceId }
  }

  if (options.enrollCode === '') return { kind: 'none' }

  // 2) 用注册码换取。
  try {
    const enrolled = await exchangeCode(options.relayUrl, options.enrollCode, {
      ...(options.deviceName === undefined ? {} : { deviceName: options.deviceName }),
      ...(options.dshVersion === undefined ? {} : { dshVersion: options.dshVersion }),
    })

    // 3) 写入凭据库。返回 undefined 表示「不改动」，因此这里必须返回记录。
    await ctx.credentials.modifyRecord(DEVICE_CREDENTIAL_KEY, async () => ({
      kind: 'grant',
      payload: {
        deviceId: enrolled.deviceId,
        deviceKey: enrolled.deviceKey,
        ...(enrolled.publicHost === undefined ? {} : { publicHost: enrolled.publicHost }),
      } satisfies StoredDeviceCredential,
    }))

    return { kind: 'enrolled', deviceKey: enrolled.deviceKey, deviceId: enrolled.deviceId }
  } catch (error) {
    return {
      kind: 'failed',
      reason: error instanceof Error ? error.message : String(error),
    }
  }
}

/**
 * 清除已存储的设备凭据（吊销后或换机时使用）。
 *
 * @param ctx - 插件上下文。
 */
export async function clearDeviceCredential(ctx: Context): Promise<void> {
  await ctx.credentials.deleteRecord(DEVICE_CREDENTIAL_KEY)
}
