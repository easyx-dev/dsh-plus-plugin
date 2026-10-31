import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Create a uniquely named temporary directory. */
export async function makeTempDir(prefix = 'dsh-plus-test-'): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix))
}

/** Remove a temporary directory, ignoring a missing path. */
export async function removeDir(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true })
}
