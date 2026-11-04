/**
 * Diagram theme: DSH's semantic tokens translated into Mermaid's `themeVariables`.
 *
 * Mermaid's built-in themes share nothing with DSH's palette, so a diagram
 * rendered with one of them reads as a foreign object inside the conversation.
 * Using the `base` theme and naming every role keeps the diagram part of the
 * card, and because each entry resolves a `--dsw-*` token, light and dark follow
 * the application with no second palette to maintain.
 *
 * If even one token cannot be resolved the whole set is dropped in favour of
 * Mermaid's built-in theme: a half-substituted palette looks worse than an
 * obviously-foreign one, and mixed text/background pairs can be unreadable.
 *
 * This mirrors ucode's `mermaid-config.ts`.
 */
import { cssColorToRgb } from './color.js'

/** The colour roles a diagram needs, mapped onto DSH's semantic tokens. */
const COLOR_TOKENS = {
  /** Canvas and node fill: the card's own surface, so the diagram sits inside it. */
  surface: '--dsw-alias-bg-layer-1',
  /** Node and actor fill, one step away from the canvas so shapes read. */
  node: '--dsw-alias-bg-layer-2',
  /** Notes and secondary blocks. */
  accent: '--dsw-alias-interactive-bg-hover',
  /** Body copy and node labels. */
  text: '--dsw-alias-label-primary',
  /** Connectors and signal lines. */
  line: '--dsw-alias-label-tertiary',
  /** Strokes and separators. */
  border: '--dsw-alias-border-l2',
} as const

type ColorRole = keyof typeof COLOR_TOKENS
type DiagramColors = Record<ColorRole, string>

/** Mermaid's config surface, narrowed to what this module sets. */
export interface MermaidThemeConfig {
  readonly theme: string
  readonly themeVariables?: Record<string, string>
  readonly fontFamily?: string
}

/**
 * Map role colours onto Mermaid's variable names.
 *
 * Mermaid splits "text", "line" and "fill" far more finely than the design
 * system does, so roles are projected rather than each variable enumerated: every
 * variable that paints a node, an actor, or a cluster takes the same fill, which
 * is what makes one diagram look like one diagram. `textColor` is set explicitly
 * for the same reason — without it several node types keep Mermaid's default
 * near-black and become unreadable on a dark canvas.
 *
 * @param colors - resolved role colours.
 * @param fontFamily - the application's UI stack.
 * @returns Mermaid's `themeVariables`.
 */
function themeVariables(colors: DiagramColors, fontFamily: string): Record<string, string> {
  return {
    background: colors.surface,
    mainBkg: colors.node,
    primaryColor: colors.node,
    primaryTextColor: colors.text,
    primaryBorderColor: colors.border,
    secondaryColor: colors.accent,
    secondaryTextColor: colors.text,
    secondaryBorderColor: colors.border,
    tertiaryColor: colors.accent,
    tertiaryTextColor: colors.text,
    tertiaryBorderColor: colors.border,
    textColor: colors.text,
    lineColor: colors.line,
    nodeBorder: colors.border,
    nodeTextColor: colors.text,
    clusterBkg: colors.surface,
    clusterBorder: colors.border,
    edgeLabelBackground: colors.surface,
    actorBkg: colors.node,
    actorBorder: colors.border,
    actorTextColor: colors.text,
    actorLineColor: colors.line,
    signalColor: colors.line,
    signalTextColor: colors.text,
    labelBoxBkgColor: colors.accent,
    labelBoxBorderColor: colors.border,
    labelTextColor: colors.text,
    loopTextColor: colors.text,
    noteBkgColor: colors.accent,
    noteBorderColor: colors.border,
    noteTextColor: colors.text,
    activationBkgColor: colors.node,
    activationBorderColor: colors.border,
    sequenceNumberColor: colors.text,
    fontFamily,
  }
}

/**
 * Read the role colours from the document.
 *
 * @param style - computed style of an element inside the conversation.
 * @returns resolved colours, or null when any token is unavailable.
 */
function readColors(style: CSSStyleDeclaration): DiagramColors | null {
  const roles = Object.entries(COLOR_TOKENS) as [ColorRole, string][]
  const resolved = roles.map(([role, token]) => {
    const raw = style.getPropertyValue(token).trim()
    return [role, raw === '' ? null : cssColorToRgb(raw)] as const
  })
  if (resolved.some(([, color]) => color === null)) return null
  return Object.fromEntries(resolved as [ColorRole, string][]) as DiagramColors
}

/** Security posture, shared by both arms. */
const BASE = {
  securityLevel: 'strict',
  startOnLoad: false,
  suppressErrorRendering: true,
  maxTextSize: 50_000,
  maxEdges: 2_000,
} as const

/**
 * Build the configuration for the current palette.
 *
 * @param isDark - whether the dark palette is active.
 * @param host - element inside the conversation, used to read the tokens.
 * @returns Mermaid's initialisation config.
 */
export function createThemeConfig(isDark: boolean, host: Element | null): MermaidThemeConfig {
  const fallback = isDark ? 'dark' : 'default'
  const style =
    host === null ? null : (host.ownerDocument.defaultView?.getComputedStyle(host) ?? null)
  if (style === null) return { ...BASE, theme: fallback }
  const colors = readColors(style)
  if (colors === null) return { ...BASE, theme: fallback }
  const fontFamily = style.fontFamily === '' ? 'sans-serif' : style.fontFamily
  return { ...BASE, theme: 'base', themeVariables: themeVariables(colors, fontFamily) }
}
