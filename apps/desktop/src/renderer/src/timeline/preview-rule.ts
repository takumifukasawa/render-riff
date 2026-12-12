/**
 * EDITOR window (TB7c, decision 0029 §5 / B1-3): Edit Preview follows the Timeline panel.
 *
 * - Preview turns on when the panel is shown for the first time (since startup or since it was
 *   last closed) and stays on while it hides behind another tab of its group.
 * - It turns off (the output restores the authored values) when the panel is closed: tab closed,
 *   narrow drawer closed, a layout without it (Show).
 * - The toolbar toggle (and the inspector / palette, seen through `timeline.state`) changes it in
 *   between; the panel rule acts again only on the next show-after-close / close.
 * - The wanted state goes to the output on every change and again on every new link (a reloaded
 *   output starts with Preview off).
 *
 * Plain data + functions; `preview-boot.ts` wires it to the shell, the link and the event.
 */
import type { PanelPresence } from '../shell/panel-presence';

export type PreviewRule = {
  readonly send: (on: boolean) => void;
  /** The next `shown` turns Preview on (at startup and after a close). */
  armed: boolean;
  /** What the output should have (null: nothing decided here yet). */
  wanted: boolean | null;
};

export function createPreviewRule(send: (on: boolean) => void): PreviewRule {
  return { send, armed: true, wanted: null };
}

function set(r: PreviewRule, on: boolean): void {
  r.wanted = on;
  r.send(on);
}

/** The Timeline panel's presence changed (or was read at boot). */
export function presencePreviewRule(r: PreviewRule, p: PanelPresence): void {
  if (p === 'shown' && r.armed) {
    r.armed = false;
    set(r, true);
  } else if (p === 'closed' && !r.armed) {
    r.armed = true;
    set(r, false);
  }
}

/** The toolbar's Preview toggle. */
export const togglePreviewRule = (r: PreviewRule, on: boolean): void => set(r, on);

/** The output reported `previewing` (any source: inspector, palette, API): kept for the next link. */
export function observePreviewRule(r: PreviewRule, previewing: boolean): void {
  if (r.wanted !== null) r.wanted = previewing;
}

/** A new link to the output: send what it should have again. */
export function linkPreviewRule(r: PreviewRule): void {
  if (r.wanted !== null) r.send(r.wanted);
}
