/**
 * MS1: shader text the user has not saved (typed, or applied only) is not dropped silently by Quit,
 * View > Reload / Force Reload or closing the editor window. Main asks the editor page which
 * functions have such text (`unsaved.list`, bounded) and, if any, lets it ask the user in its notice
 * strip (renderer/src/projects/leave-unsaved.ts). An editor that is closed, crashed or does not
 * answer never holds anything. Never a native dialog (background mode). Electron is injected.
 */
import type { LeaveKind } from '../shared/editor-ask';
import { askEditor, type EditorAsker } from './editor-ask';

/** Resolves false when the user wants to stay. `asking`: called once there is a question open. */
export type LeaveAsk = (kind: LeaveKind, asking?: () => void) => Promise<boolean>;

export function createLeaveAsk(d: {
  asker: EditorAsker;
  timeoutMs: number;
  /** Bring the question where the user sees it (does nothing in background mode). */
  show: () => void;
}): LeaveAsk {
  return async (kind, asking) => {
    try {
      const names = await askEditor(d.asker, 'unsaved.list', d.timeoutMs);
      if (!Array.isArray(names) || names.length === 0) return true;
      const answer = askEditor(d.asker, `unsaved.${kind}`, null);
      asking?.();
      d.show();
      return (await answer) !== false;
    } catch {
      return true; // no editor page (any more), or one that hangs
    }
  };
}

/** Unpackaged e2e builds close apps with edited text all the time: asked only when a test wants it. */
export function asksUnsaved(env: NodeJS.ProcessEnv, isPackaged: boolean): boolean {
  if (isPackaged || env['RENDER_RIFF_E2E'] !== '1') return true;
  return env['RENDER_RIFF_UNSAVED_ASK'] === '1';
}

type ClosingWindow = {
  on(event: 'close', cb: (e: { preventDefault(): void }) => void): unknown;
  isDestroyed(): boolean;
  close(): void;
};

/** Ask before the editor window closes. `passes`: it closes at once (a quit that goes on). */
export function guardClose(
  win: ClosingWindow,
  d: { ask: () => Promise<boolean>; passes: () => boolean },
): void {
  let state: 'open' | 'asking' | 'closing' = 'open';
  win.on('close', (e) => {
    if (state === 'closing' || d.passes()) return;
    e.preventDefault();
    if (state === 'asking') return;
    state = 'asking';
    void d.ask().then((go) => {
      state = go ? 'closing' : 'open';
      if (go && !win.isDestroyed()) win.close();
    });
  });
}

/** How long after the system said it ends a quit is taken for a part of that. */
const SYSTEM_END_MS = 60_000;

/** The system shuts down or the user logs out: `ends()` is true for a while (it can be cancelled). */
export function createSystemEnd(now: () => number = Date.now): { note(): void; ends(): boolean } {
  let until = 0;
  return {
    note: () => (until = now() + SYSTEM_END_MS),
    ends: () => now() < until,
  };
}
