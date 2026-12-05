/**
 * A stylesheet imported as its source text.
 *
 * The browser half has no CSS pipeline: the platform's module table is frozen
 * and nothing resolves a `.css` import at runtime. The diff component's sheet
 * therefore travels as text through a package-local chunk (the build maps
 * `.css` to `text`), and the chunk injects it into a `<style>` element — the
 * same mechanism the Mermaid cards use, one level down.
 */
declare module '*.css' {
  const source: string
  export default source
}
