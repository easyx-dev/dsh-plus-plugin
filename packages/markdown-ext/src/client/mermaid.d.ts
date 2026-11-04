/**
 * Minimal ambient shape for the bundled Mermaid runtime.
 *
 * `runtime.ts` is only ever compiled by the chunk build, where esbuild resolves
 * the real package. The workspace typecheck never installs Mermaid (it is a
 * three-megabyte browser dependency needed only to produce that chunk), so this
 * declaration supplies the handful of members the code calls. Keep it in step
 * with the calls in `runtime.ts`; it is deliberately not a full typing of
 * Mermaid.
 */
declare module 'mermaid' {
  /** Render options the card passes through. */
  interface InitializeOptions {
    startOnLoad: boolean
    securityLevel: 'strict' | 'loose' | 'antiscript' | 'sandbox'
    suppressErrorRendering: boolean
    theme: string
    maxTextSize: number
    maxEdges: number
  }

  /** One rendered diagram. */
  interface RenderResult {
    svg: string
    bindFunctions?: (element: Element) => void
  }

  interface Mermaid {
    initialize(options: InitializeOptions): void
    render(id: string, source: string): Promise<RenderResult>
    parse(source: string): Promise<unknown>
  }

  const mermaid: Mermaid
  export default mermaid
}