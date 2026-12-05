import { describe, expect, it } from 'vitest'
import { FRP_VERSION, frpcReleaseTarget, parseFrpChecksums } from '../../packages/remote/src/frpc-download.ts'

describe('frpc 运行时下载', () => {
  it('frp 版本是钉死的，不能跟着上游漂', () => {
    // frpc 与 frps 必须同版本，所以这里钉一个具体值而不是范围。
    expect(FRP_VERSION).toMatch(/^\d+\.\d+\.\d+$/)
  })

  it('四个受支持平台各有对应的 release 资产名', () => {
    expect(frpcReleaseTarget('darwin', 'arm64')).toBe('darwin_arm64')
    expect(frpcReleaseTarget('darwin', 'x64')).toBe('darwin_amd64')
    expect(frpcReleaseTarget('linux', 'x64')).toBe('linux_amd64')
    expect(frpcReleaseTarget('linux', 'arm64')).toBe('linux_arm64')
  })

  it('不支持的平台返回 undefined，由调用方给出可读提示', () => {
    expect(frpcReleaseTarget('win32', 'x64')).toBeUndefined()
    expect(frpcReleaseTarget('freebsd', 'arm64')).toBeUndefined()
  })

  it('解析 release 的校验和文件', () => {
    const text = [
      'a'.repeat(64) + '  frp_0.71.1_linux_amd64.tar.gz',
      'b'.repeat(64) + '  frp_0.71.1_darwin_arm64.tar.gz',
      '',
      '# 注释与空行不算记录',
      'not-a-checksum-line',
    ].join('\n')
    const map = parseFrpChecksums(text)
    expect(map.size).toBe(2)
    expect(map.get('frp_0.71.1_linux_amd64.tar.gz')).toBe('a'.repeat(64))
    expect(map.get('frp_0.71.1_darwin_arm64.tar.gz')).toBe('b'.repeat(64))
  })

  it('空文件解析出空表，调用方据此报“没有校验和”而不是放行', () => {
    expect(parseFrpChecksums('').size).toBe(0)
    expect(parseFrpChecksums('\n\n').size).toBe(0)
  })
})
