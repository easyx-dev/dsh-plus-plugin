/**
 * The cards' stylesheet, injected by the bundle itself.
 *
 * A client plugin bundle has no CSS pipeline: the platform module table is
 * frozen and a stylesheet import would need a loader this package does not
 * have. Injecting one <style> at activation is the smallest thing that works
 * and keeps the plugin removable — deactivation removes the tag with the rest
 * of the fiber's effects.
 *
 * ## No title bar on the card
 *
 * The platform already draws a code-card header immediately above this card.
 * A second bar under it made the two read as an accidental stack, so the card
 * has no chrome of its own: controls float at the top-right corner and fade in
 * on hover or keyboard focus, the same rule the platform's own code and table
 * actions follow. Touch devices have no hover, so the actions stay visible there
 * instead of becoming unreachable.
 *
 * The fullscreen viewer is the exception: its toolbar is always visible, because
 * a dialog whose only close control is invisible is a trap.
 *
 * Every colour is a theme token, so the cards follow the application's light
 * and dark switch without reading it. The original code block stays in the
 * document and is hidden by the rules below: the platform's React tree is never
 * mutated, only covered.
 */

/** Identifies this plugin's stylesheet, for de-duplication and removal. */
export const STYLE_ELEMENT_ID = 'dsh-markdown-ext'

/** The whole stylesheet. */
const CSS = [
  // The card frame.
  // The top margin is what the floating toolbar sits in: the controls belong
  // outside the card so they can never cover the diagram, and reserving the
  // strip keeps revealing them from shifting the conversation.
  '.dsh-mm{position:relative;margin:36px 0 10px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.2));border-radius:var(--dsw-radius-md,12px);background:var(--dsw-alias-bg-layer-1,transparent)}',

  // The original fence: covered, never removed. Hiding it here keeps the
  // platform's node, its identity and its React reconciliation untouched.
  //
  // The structure is one level deeper than "card then pre":
  //   .md-code-block > div(banner) + div > .dsh-mm + pre
  // so the banner is NOT a sibling of the card — it sits in the preceding
  // wrapper. Hiding only the pre therefore strands an 18px header above the
  // diagram, which is why the whole original branch is hidden. :has() keeps
  // this scoped to enhanced blocks; an untouched code block keeps its header.
  '.md-code-block:has(> div > .dsh-mm) > div:first-child{display:none}',
  '.md-code-block:has(> div > .dsh-mm) > div:last-child > pre{display:none}',

  // The whole card is the hover target. :focus-within is what lets a keyboard
  // reach the controls, which a bare :hover rule would hide from Tab.
  // Parked above the card's top-right corner, not over its content. :hover on
  // the card still matches while the pointer is on these descendants, so the
  // controls stay reachable even though they sit outside the border box.
  '.dsh-mm-actions{position:absolute;top:-32px;right:0;z-index:1;display:flex;align-items:center;gap:4px;opacity:0;transition:opacity .12s ease}',
  '.dsh-mm:hover .dsh-mm-actions,.dsh-mm:focus-within .dsh-mm-actions{opacity:1}',
  '@media (pointer:coarse){.dsh-mm-actions{opacity:1}}',

  // Controls. Shared by the card's hover layer and the viewer's toolbar.
  '.dsh-mm-btn{display:inline-flex;align-items:center;justify-content:center;min-width:26px;height:26px;padding:0 8px;color:var(--dsw-alias-label-secondary,#666);font:12px/1 inherit;background:var(--dsw-alias-bg-layer-2,rgba(255,255,255,.86));border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.25));border-radius:var(--dsw-radius-sm,8px);backdrop-filter:blur(6px);cursor:pointer;appearance:none}',
  '.dsh-mm-btn:hover{color:var(--dsw-alias-label-primary,#111);background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12))}',
  '.dsh-mm-btn:focus-visible{outline:2px solid var(--dsw-alias-button-primary-fill,#4c6ef5);outline-offset:1px}',
  ".dsh-mm-btn[aria-pressed='true']{color:var(--dsw-alias-button-primary-fill,#4c6ef5);border-color:var(--dsw-alias-button-primary-fill,#4c6ef5)}",

  // Diagram body.
  '.dsh-mm-body{padding:12px;overflow-x:auto}',
  '.dsh-mm-pane{display:block;cursor:zoom-in}',
  '.dsh-mm-pane svg{display:block;max-width:100%;height:auto;margin:0 auto}',
  ".dsh-mm-pane[data-state='loading'],.dsh-mm-pane[data-state='error']{display:flex;align-items:center;justify-content:center;min-height:96px;padding:12px 4px;color:var(--dsw-alias-label-tertiary,#888);font:12px/20px var(--dsh-font-markdown-code,ui-monospace,monospace);white-space:pre-wrap;text-align:center}",
  ".dsh-mm-pane[data-state='error']{color:var(--dsw-alias-state-error-primary,#d33)}",

  // Source view.
  '.dsh-mm-code{display:none;margin:0;padding:12px 14px;overflow-x:auto;color:var(--dsw-alias-label-primary,#e6e6e6);font:var(--dsh-font-markdown-code-block,13px/1.7 ui-monospace,SFMono-Regular,Menlo,monospace);white-space:pre;tab-size:4}',
  '.dsh-mm-error{display:none;padding:8px 14px 0;color:var(--dsw-alias-state-error-primary,#d33);font:12px/20px var(--dsh-font-markdown-code,ui-monospace,monospace);white-space:pre-wrap}',
  // Code view keeps the frame but drops the diagram padding so source lines up
  // with the platform's own code blocks.
  ".dsh-mm[data-view='code'] .dsh-mm-body{padding:0}",
  ".dsh-mm[data-view='code'] .dsh-mm-pane{display:none}",
  ".dsh-mm[data-view='code'] .dsh-mm-code{display:block}",
  ".dsh-mm[data-view='code'][data-state='error'] .dsh-mm-error{display:block}",

  // A failed diagram offers no diagram actions: the source is all that is left.
  ".dsh-mm[data-state='error'] .dsh-mm-view-control{display:none}",
  ".dsh-mm:not([data-state='ok']) .dsh-mm-diagram-action{display:none}",

  // The live status must not add page-level overflow while a conversation
  // scrolls, so it is clipped by the card rather than positioned in the flow.
  '.dsh-mm-sr{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}',

  // Fullscreen viewer.
  '.dsh-mm-viewer{position:fixed;z-index:2147483000;inset:0;display:flex;flex-direction:column;background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#222)}',
  '.dsh-mm-viewer[hidden]{display:none}',
  '.dsh-mm-viewer-bar{display:flex;flex:0 0 auto;align-items:center;gap:8px;min-height:48px;padding:6px 12px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.3));background:var(--dsw-alias-bg-layer-1,rgba(30,30,30,.98))}',
  '.dsh-mm-viewer-title{margin-right:auto;overflow:hidden;color:var(--dsw-alias-label-secondary,#bbb);font:12px/20px var(--dsh-font-markdown-code,ui-monospace,monospace);text-overflow:ellipsis;white-space:nowrap}',

  // The viewer toolbar is always visible. It deliberately does not reuse
  // .dsh-mm-actions: that class is the card's hover-reveal layer, and inheriting
  // its opacity:0 would leave the viewer with no visible way to close it.
  '.dsh-mm-viewer-actions{display:flex;flex:0 0 auto;align-items:center;gap:4px}',
  '.dsh-mm-btn-close{padding:0 12px}',

  '.dsh-mm-viewer-viewport{position:relative;flex:1;min-height:0;overflow:hidden;cursor:grab;touch-action:none}',
  ".dsh-mm-viewer-viewport[data-dragging='true']{cursor:grabbing}",
  // The stage is positioned by an explicit pixel translate written from script,
  // so it must not also be centred by CSS — doing both applies the offset twice.
  '.dsh-mm-viewer-stage{position:absolute;top:0;left:0;transform-origin:0 0}',
  // Script pins the SVG to the content layer's size; this only stops the
  // platform's max-width rule from shrinking it back down.
  '.dsh-mm-viewer-stage svg{display:block;max-width:none;height:100%;background:transparent}',

  '@media (prefers-reduced-motion:reduce){.dsh-mm *{transition:none!important;animation:none!important}}',
].join('\n')

/**
 * Install the stylesheet once.
 *
 * @returns a disposer that removes the tag it added.
 */
export function installStyles(): () => void {
  if (typeof document === 'undefined') return () => {}
  if (document.getElementById(STYLE_ELEMENT_ID) !== null) return () => {}
  const tag = document.createElement('style')
  tag.id = STYLE_ELEMENT_ID
  tag.textContent = CSS
  document.head.appendChild(tag)
  return () => {
    tag.remove()
  }
}