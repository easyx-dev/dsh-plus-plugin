/**
 * `dshRemote` namespace dictionary: the relay entry and dialog copy.
 *
 * Kept in its own module so the launcher imports nothing but types and this key
 * set, and so the namespace merge is declared exactly once.
 */

import type {} from '@deepseek-ai/dsh-client-ui-slots'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Relay entry and its binding flow's states. */
    dshRemote: SettingsLocaleKey
  }
}

/** Simplified Chinese dictionary and key-set source of truth. */
export const zh = {
  title: 'Relay 中继',
  relayUrl: 'relay 域名',
  relayPlaceholder: 'https://relay.example.com',
  bound: '已绑定',
  boundTunnel: '已绑定，隧道已启动',
  requesting: '正在打开 relay 页面…',
  waitingApproval: '等待你在浏览器里登录并确认…',
  openApproval: '重新打开授权页',
  processing: '处理中…',
  signIn: '登录',
  needRelay: '请先填写 relay 域名',
  expired: '设备码已失效，请重试',
  timeout: '等待授权超时',
  deviceId: '设备 ID',
  tunnelOpen: '隧道已连接',
  tunnelConnecting: '隧道连接中…',
  tunnelOffline: '隧道离线，正在重试',
  tunnelIdle: '隧道未启动',
  tunnelDenied: 'relay 拒绝了接入：{reason}',
  resync: '重新同步配置',
  resynced: '已重新拉取配置并重启 frpc',
  resyncHint: 'relay 侧策略或配置模板变更后用它：会重新拉取 frpc 配置并重启 frpc，无需重启 DSH。',
  unbind: '解除绑定',
  unbound: '已解除绑定（本机不再拨号）',
  close: '关闭',
  hint: '点击后会打开 relay 页面，请在那里用客户端账号登录并确认授权；本机不会接触你的账号密码。',
  unbindHint: '解除绑定只影响本机，relay 上的设备与访问记录仍由 relay 管理端管理。',
} satisfies Record<string, string>

/** Relay dictionary key union. */
export type SettingsLocaleKey = keyof typeof zh

/** English dictionary, checked against the Chinese key set. */
export const en = {
  title: 'Relay',
  relayUrl: 'Relay domain',
  relayPlaceholder: 'https://relay.example.com',
  bound: 'Signed in',
  boundTunnel: 'Signed in; the tunnel is running',
  requesting: 'Opening the relay page…',
  waitingApproval: 'Waiting for you to sign in and approve in the browser…',
  openApproval: 'Reopen the approval page',
  processing: 'Working…',
  signIn: 'Sign in',
  needRelay: 'Fill in the relay domain first',
  expired: 'That request expired; try again',
  timeout: 'Timed out waiting for approval',
  deviceId: 'Device ID',
  tunnelOpen: 'Tunnel connected',
  tunnelConnecting: 'Connecting the tunnel…',
  tunnelOffline: 'Tunnel offline; retrying',
  tunnelIdle: 'Tunnel not started',
  tunnelDenied: 'The relay refused the tunnel: {reason}',
  resync: 'Resync config',
  resynced: 'Config re-fetched and frpc restarted',
  resyncHint: 'Use after the relay changes its policy or config template: re-fetches the frpc config and restarts frpc, without restarting DSH.',
  unbind: 'Unbind',
  unbound: 'Unbound (this machine no longer dials)',
  close: 'Close',
  hint: 'This opens the relay page — sign in with your client account and approve there; this machine never sees your password.',
  unbindHint: 'Unbinding only affects this machine; the relay still owns the device record and its access history.',
} satisfies Record<SettingsLocaleKey, string>
