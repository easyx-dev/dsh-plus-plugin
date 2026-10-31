/** Await one timer tick. */
export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Poll until `probe` returns a truthy value, or fail with a useful label. */
export async function waitFor<T>(
  probe: () => T | undefined | false | null,
  options: { timeoutMs?: number; intervalMs?: number; label?: string } = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 30_000
  const intervalMs = options.intervalMs ?? 100
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = probe()
    if (value) return value
    if (Date.now() > deadline) {
      throw new Error('timed out waiting for ' + (options.label ?? 'condition'))
    }
    await delay(intervalMs)
  }
}
