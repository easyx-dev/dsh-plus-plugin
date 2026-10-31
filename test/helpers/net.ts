import { createServer } from 'node:net'

/** Reserve a loopback port, then release it for the child process to bind. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (address === null || typeof address === 'string') {
        server.close()
        reject(new Error('could not allocate a port'))
        return
      }
      const port = address.port
      server.close(() => resolve(port))
    })
  })
}
