import { request as httpRequest } from 'node:http'

/** One HTTP exchange performed with `node:http`, which sends Host verbatim. */
export interface NodeHttpResponse {
  readonly status: number
  readonly headers: import('node:http').IncomingHttpHeaders
  readonly text: string
  readonly json: unknown
}

/**
 * Perform one request against a loopback listener without following redirects.
 *
 * `fetch` (undici) silently drops a caller-supplied `host` header, so the Host
 * fence cannot be tested with it. This helper exists for those cases only.
 */
export function nodeRequest(
  port: number,
  path: string,
  headers: Record<string, string> = {},
  options: { method?: string; body?: string } = {},
): Promise<NodeHttpResponse> {
  const body = options.body
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path,
        method: options.method ?? 'GET',
        headers: {
          ...headers,
          ...(body === undefined ? {} : { 'content-length': String(Buffer.byteLength(body)) }),
        },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let json: unknown
          try {
            json = JSON.parse(text)
          } catch {
            json = undefined
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json })
        })
      },
    )
    req.on('error', reject)
    if (body !== undefined) req.write(body)
    req.end()
  })
}
