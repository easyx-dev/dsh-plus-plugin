import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runProcess } from './process.ts'

const pkgDir = fileURLToPath(new URL('../../dsh-plus', import.meta.url))

/** Pack the publishable plugin into `work` and return the tarball path. */
export async function packPlugin(work: string): Promise<string> {
  const result = await runProcess('npm', [
    'pack', '--silent', '--cache', join(work, 'npm-cache'), '--pack-destination', work,
  ], { cwd: pkgDir })
  const name = result.stdout.trim().split('\n').pop()
  if (name === undefined || name === '') throw new Error('npm pack produced no tarball')
  return join(work, name)
}
