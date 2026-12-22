/**
 * F6-6: where the failure table's texts show (failures.ts). A fatal text covers the page; the
 * others are lines in the bottom-left corner (the same text once; at most `MAX_LINES`, newest
 * last). Every text also goes to the console.
 */
import { failureMessage, type PlayerFailure } from './failures';

const MAX_LINES = 6;

export type StatusView = {
  fail(f: PlayerFailure): void;
  /** A fatal text (stops the player: the caller does not go on). */
  fatal(text: string): void;
  /** A corner line (drawing goes on). */
  line(text: string): void;
  lines(): readonly string[];
  fatalText(): string | null;
};

export function createStatusView(root: HTMLElement): StatusView {
  const doc = root.ownerDocument;
  const corner = doc.createElement('div');
  corner.className = 'rr-player-lines';
  corner.setAttribute('role', 'status');
  root.appendChild(corner);
  const shown: string[] = [];
  let fatal: string | null = null;
  const view: StatusView = {
    fail(f) {
      const m = failureMessage(f);
      if (m.fatal) view.fatal(m.text);
      else view.line(m.text);
    },
    fatal(text) {
      console.error(`[player] ${text}`);
      fatal = text;
      const box = doc.createElement('div');
      box.className = 'rr-player-fatal';
      box.setAttribute('role', 'alert');
      box.textContent = text;
      root.appendChild(box);
    },
    line(text) {
      if (shown.includes(text)) return;
      console.warn(`[player] ${text}`);
      shown.push(text);
      if (shown.length > MAX_LINES) shown.shift();
      corner.replaceChildren(
        ...shown.map((t) => {
          const p = doc.createElement('div');
          p.textContent = t;
          return p;
        }),
      );
    },
    lines: () => shown,
    fatalText: () => fatal,
  };
  return view;
}
