/**
 * F6-6: where the failure table's texts show (failures.ts). A fatal text covers the page; the
 * others are lines in the bottom-left corner (the same text once; at most `MAX_LINES`, newest
 * last). Every text also goes to the console.
 */
import { failureMessage, type PlayerFailure } from './failures';

const MAX_LINES = 6;

export type StatusView = {
  /** Returns what takes the corner line away again (nothing for a fatal text). */
  fail(f: PlayerFailure): () => void;
  /** A fatal text (stops the player: the caller does not go on). */
  fatal(text: string): void;
  /** A corner line (drawing goes on). Returns what takes it away again. */
  line(text: string): () => void;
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
  const draw = () =>
    corner.replaceChildren(
      ...shown.map((t) => {
        const p = doc.createElement('div');
        p.textContent = t;
        return p;
      }),
    );
  const view: StatusView = {
    fail(f) {
      const m = failureMessage(f);
      if (!m.fatal) return view.line(m.text);
      view.fatal(m.text);
      return () => {};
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
      const remove = () => {
        const i = shown.indexOf(text);
        if (i < 0) return;
        shown.splice(i, 1);
        draw();
      };
      if (shown.includes(text)) return remove;
      console.warn(`[player] ${text}`);
      shown.push(text);
      if (shown.length > MAX_LINES) shown.shift();
      draw();
      return remove;
    },
    lines: () => shown,
    fatalText: () => fatal,
  };
  return view;
}
