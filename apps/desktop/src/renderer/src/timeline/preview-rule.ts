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
 * - RB3: a reloaded editor whose panel is closed turns off a Preview the output still reports; a
 *   `timeline.state` that disagrees with what was just sent is a push from before the command and
 *   is ignored until the echo arrives (at most `PREVIEW_ECHO_MS`).
 *
 * Plain data + functions; `preview-boot.ts` wires it to the shell, the link and the event.
 */
import type { PanelPresence } from '../shell/panel-presence';

/** RB3: how long a sent state waits for its echo before outside reports count again. */
export const PREVIEW_ECHO_MS = 1000;

export type PreviewRule = {
  readonly send: (on: boolean) => void;
  readonly now: () => number;
  /** The next `shown` turns Preview on (at startup and after a close). */
  armed: boolean;
  /** What the output should have (null: nothing decided here yet). */
  wanted: boolean | null;
  /** The panel's last presence (null: not read yet). */
  presence: PanelPresence | null;
  /** RB3: the state sent last and until when a disagreeing report is taken as stale. */
  pending: { on: boolean; until: number } | null;
};

export function createPreviewRule(
  send: (on: boolean) => void,
  now: () => number = Date.now,
): PreviewRule {
  return { send, now, armed: true, wanted: null, presence: null, pending: null };
}

function sendWanted(r: PreviewRule, on: boolean): void {
  r.pending = { on, until: r.now() + PREVIEW_ECHO_MS };
  r.send(on);
}

function set(r: PreviewRule, on: boolean): void {
  r.wanted = on;
  sendWanted(r, on);
}

/** The Timeline panel's presence changed (or was read at boot). */
export function presencePreviewRule(r: PreviewRule, p: PanelPresence): void {
  r.presence = p;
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
  if (r.wanted === null) {
    // RB3: a reloaded editor with the panel closed: the output kept Preview from before
    if (previewing && r.presence === 'closed') set(r, false);
    return;
  }
  const p = r.pending;
  if (p) {
    if (p.on !== previewing && r.now() < p.until) return; // sent before our command arrived
    r.pending = null;
  }
  r.wanted = previewing;
}

/** A new link to the output: send what it should have again. */
export function linkPreviewRule(r: PreviewRule): void {
  if (r.wanted !== null) sendWanted(r, r.wanted);
}
