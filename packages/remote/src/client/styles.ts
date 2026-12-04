/**
 * Stylesheet for the sidebar-foot relay entry and its dialog.
 *
 * A client plugin bundle has no CSS pipeline: the platform module table is
 * frozen and a stylesheet import would need a loader this package does not
 * have. Injecting one <style> at activation is the smallest thing that works
 * and keeps the plugin removable — deactivation removes the tag with the rest
 * of the fiber's effects (same approach as markdown-ext).
 *
 * ## One icon, beside the account row
 *
 * `sidebar.footer.action` is documented as "actions beside Settings at the
 * sidebar foot", but the shipped shell renders it as its own row *above* the
 * account row (`footArea` = column of `footerActions` + `settingsArea`). The
 * entry is one small icon, so a whole row of its own reads as wasted height and
 * puts it far from the account it belongs next to. When the column is wide the
 * rules below fold the foot into a single row: account row first, the icon at
 * its right edge.
 *
 * The fold is keyed on the framework's own `data-slot` attributes (the slot
 * names are a contract; the CSS-module class hashes are not), so if a future
 * shell changes that wrapper the rules simply stop matching and the entry falls
 * back to its own row above the account — degraded, never broken. The rail
 * (56px) cannot fit two 36px controls side by side, so there the entry keeps its
 * own row above the avatar; that is also why the fold is keyed on
 * `.dsh-relay-layer:not(.dsh-relay-rail)`.
 *
 * Every colour is a theme token, so the row follows the application's light and
 * dark switch without reading it.
 */

/** Identifies this plugin's stylesheet, for de-duplication and removal. */
export const STYLE_ELEMENT_ID = 'dsh-plus-remote-styles'

/**
 * The foot: the one element whose direct children are the row holding the
 * footer-action seat and the row holding the settings seat.
 *
 * Both halves are ordinary `:has(> div > …)` arguments, never nested `:has()`
 * (CSS forbids that), and no platform class name participates — only the slot
 * names, which are a contract.
 */
const WIDE_FOOT =
  'div:has(> div > [data-slot="sidebar.footer.action"] .dsh-relay-layer:not(.dsh-relay-rail))' +
  ':has(> div > [data-slot="sidebar.settings"])'

/** The foot row that directly holds the footer-action seat. */
const ACTIONS_ROW = WIDE_FOOT + '>div:has(> [data-slot="sidebar.footer.action"])'

/** The foot row that directly holds the settings (account) seat. */
const SETTINGS_ROW = WIDE_FOOT + '>div:has(> [data-slot="sidebar.settings"])'

/** The whole stylesheet. */
const CSS = [
  // The wide foot becomes one row: account row first, relay icon after it.
  `${WIDE_FOOT}{flex-direction:row;align-items:center;gap:4px}`,
  `${ACTIONS_ROW}{order:2;flex:none;width:auto}`,
  `${SETTINGS_ROW}{order:1;flex:1;min-width:0;width:auto}`,
  // The launcher is one icon; it adds no row height of its own.
  '.dsh-relay-layer{display:flex;align-items:center;justify-content:center;flex:none}',
  // 28px is the platform's small icon-button edge (sidebar toggle, settings close).
  '.dsh-relay-trigger{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;width:28px;height:28px;margin:0;padding:0;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;cursor:pointer}',
  '@media (hover:hover){.dsh-relay-trigger:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}}',
  '.dsh-relay-trigger:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}',
  '.dsh-relay-trigger[aria-expanded=true]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}',
  // The tunnel state rides the icon's colour: green up, amber retrying, dim idle.
  '.dsh-relay-trigger[data-dsh-relay-phase=open]{color:var(--dsw-alias-state-success-primary)}',
  '.dsh-relay-trigger[data-dsh-relay-phase=connecting],.dsh-relay-trigger[data-dsh-relay-phase=offline]{color:var(--dsw-alias-state-warn-primary)}',
  // The rail cannot fit two controls in 56px, so there the entry keeps its own
  // row above the avatar, sized like the account trigger (36px).
  '.dsh-relay-layer.dsh-relay-rail{width:36px;height:36px}',
  '.dsh-relay-rail .dsh-relay-trigger{width:36px;height:36px;border-radius:var(--dsw-radius-md)}',
  // The dialog body.
  '.dsh-relay-dialog{display:flex;flex-direction:column;gap:14px;padding:4px 2px 2px}',
  '.dsh-relay-field{display:block;margin:0}',
  '.dsh-relay-field>span{display:block;margin-bottom:6px;font-size:13px;color:var(--dsw-alias-label-secondary)}',
  '.dsh-relay-input{box-sizing:border-box;width:100%;padding:7px 10px;border:1px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);background:transparent;color:inherit;font:inherit;font-size:13px}',
  '.dsh-relay-input:disabled{opacity:.6}',
  '.dsh-relay-input:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-1px}',
  '.dsh-relay-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px}',
  '.dsh-relay-button{box-sizing:border-box;height:30px;padding:0 12px;border:1px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;cursor:pointer}',
  '@media (hover:hover){.dsh-relay-button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}}',
  '.dsh-relay-button:disabled{opacity:.55;cursor:default}',
  '.dsh-relay-status{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--dsw-alias-label-secondary)}',
  '.dsh-relay-status strong{color:var(--dsw-alias-label-primary);font-weight:500}',
  '.dsh-relay-error{font-size:13px;color:var(--dsw-alias-state-error-primary)}',
  '.dsh-relay-note{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}',
  '.dsh-relay-material{font-family:var(--ds-font-family-code,monospace);font-size:12px;color:var(--dsw-alias-label-secondary);word-break:break-all}',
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
