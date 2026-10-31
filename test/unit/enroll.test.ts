import { describe, expect, it } from 'vitest'
import {
  DEVICE_CREDENTIAL_KEY,
  clearDeviceCredential,
  readDeviceCredential,
  resolveStoredCredential,
  storeDeviceCredential,
} from '../../packages/remote/src/enroll.ts'

/** A context exposing only the credential methods enroll.ts uses. */
function makeContext(store: Map<string, { kind: string; payload: unknown }>) {
  return {
    credentials: {
      async readRecord(key: string) {
        return store.get(key)
      },
      async deleteRecord(key: string) {
        store.delete(key)
      },
      async modifyRecord(key: string, update: () => Promise<unknown>) {
        store.set(key, (await update()) as { kind: string; payload: unknown })
      },
    },
  } as never
}

describe('device credential store', () => {
  it('stores under the dsh-plus/device key and reads it back', async () => {
    const store = new Map<string, { kind: string; payload: unknown }>()
    await storeDeviceCredential(makeContext(store), 'device-1', 'secret', 'wss://relay.example/tunnel')
    expect(store.has(DEVICE_CREDENTIAL_KEY)).toBe(true)
    const stored = await readDeviceCredential(makeContext(store))
    expect(stored).toEqual({
      deviceId: 'device-1',
      deviceKey: 'secret',
      relayUrl: 'wss://relay.example/tunnel',
    })
    expect(await resolveStoredCredential(makeContext(store))).toEqual({
      kind: 'existing',
      deviceKey: 'secret',
      deviceId: 'device-1',
    })
  })

  it('reports none when the key is absent', async () => {
    const store = new Map<string, { kind: string; payload: unknown }>()
    expect(await readDeviceCredential(makeContext(store))).toBeUndefined()
    expect(await resolveStoredCredential(makeContext(store))).toEqual({ kind: 'none' })
  })

  it('rejects a malformed grant instead of trusting it', async () => {
    const store = new Map<string, { kind: string; payload: unknown }>()
    store.set(DEVICE_CREDENTIAL_KEY, { kind: 'grant', payload: { deviceKey: '', deviceId: 'x' } })
    expect(await readDeviceCredential(makeContext(store))).toBeUndefined()
    store.set(DEVICE_CREDENTIAL_KEY, { kind: 'other', payload: { deviceKey: 'k', deviceId: 'x' } })
    expect(await readDeviceCredential(makeContext(store))).toBeUndefined()
  })

  it('clears the stored credential', async () => {
    const store = new Map<string, { kind: string; payload: unknown }>()
    await storeDeviceCredential(makeContext(store), 'device-1', 'secret')
    await clearDeviceCredential(makeContext(store))
    expect(store.size).toBe(0)
    expect(await readDeviceCredential(makeContext(store))).toBeUndefined()
  })
})
