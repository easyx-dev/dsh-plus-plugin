import { expect } from 'vitest'

/**
 * Soft assertion in the shape the acceptance probes use.
 *
 * All checks run even when one fails, so a broken run reports every drift
 * instead of only the first; Vitest still fails the test at the end.
 */
export function createCheck(): (ok: boolean, label: string, detail?: string) => void {
  return (ok, label, detail = '') => {
    expect.soft(ok, detail === '' ? label : label + ' — ' + detail).toBe(true)
  }
}
