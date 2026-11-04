/**
 * The lazy chunk's entry: the Mermaid runtime, themed from DSH's own tokens.
 *
 * This file is bundled on its own and fetched by the client bootstrap through
 * `require.async`, so the ~3.4 MB runtime never enters the startup bundle. It
 * must stay self-contained: the platform's lazy-CJS protocol cannot resolve a
 * relative `client*.js` dependency from inside a chunk.
 */
import mermaid from 'mermaid'
import { createThemeConfig, type MermaidThemeConfig } from './theme.js'

export default mermaid

/** How a successfully rendered diagram is handed back to the card. */
export interface RenderResult {
  /** The generated SVG markup. */
  readonly svg: string
  /** Mermaid's optional post-render hook, kept so labels and tooltips bind. */
  readonly bindFunctions: ((element: Element) => void) | undefined
}

/** Options a card passes for one render. */
export interface RenderOptions {
  /** Whether the surrounding surface is in the dark theme. */
  readonly dark: boolean
  /** Element inside the conversation, used to read the design tokens. */
  readonly host: Element
}

let configured: MermaidThemeConfig | undefined
let nextId = 0

/**
 * Apply a configuration once per distinct value.
 *
 * `initialize` is global state, and every render would otherwise re-initialise
 * before laying out. Comparing the resolved config is what lets an unchanged
 * palette skip the call while a theme switch still takes effect.
 */
function configure(options: RenderOptions): void {
  const next = createThemeConfig(options.dark, options.host)
  if (configured !== undefined && sameConfig(configured, next)) return
  mermaid.initialize(next as never)
  configured = next
}

/** Compare two resolved configurations by value. */
function sameConfig(left: MermaidThemeConfig, right: MermaidThemeConfig): boolean {
  if (left.theme !== right.theme) return false
  if (left.fontFamily !== right.fontFamily) return false
  const a = left.themeVariables
  const b = right.themeVariables
  if (a === undefined || b === undefined) return a === b
  return JSON.stringify(a) === JSON.stringify(b)
}

/**
 * Render one diagram.
 *
 * @param source - validated Mermaid source.
 * @param options - theme inputs.
 * @returns the SVG and Mermaid's binding hook.
 */
export async function render(source: string, options: RenderOptions): Promise<RenderResult> {
  configure(options)
  const id = `dsh-plus-mermaid-${String(++nextId)}`
  const result = await mermaid.render(id, source)
  return { svg: result.svg, bindFunctions: result.bindFunctions }
}

/**
 * Validate a source without producing layout.
 *
 * The rejection arm is what makes this useful: Mermaid accepts a bare `graph`
 * and rejects `graph = new Graph()`, which is exactly the distinction a
 * keyword scan cannot make.
 *
 * @param source - candidate diagram source.
 * @param onReject - receives Mermaid's first error line when it rejects.
 * @returns whether Mermaid accepts the source.
 */
export async function parse(source: string, onReject?: (reason: string) => void): Promise<boolean> {
  configure({ dark: false, host: document.documentElement })
  try {
    await mermaid.parse(source)
    return true
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    onReject?.(message.split('\n')[0] ?? message)
    return false
  }
}
