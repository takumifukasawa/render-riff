/**
 * EDITOR window (F6-11, plan f6-export): an export needs the Stage 3 view open in the output
 * (its effect and field shaders are compiled only then). `acquire` opens the view when it is
 * closed and waits until the output's compile record is complete; `release` closes it again if
 * `acquire` was the one that opened it. Pure logic over injected deps (tested with fakes).
 *
 * "Complete" is the output's own answer (RX1, `export.ready`): the view is open, nothing it needs
 * is still to be read or sent to the compiler, and no compile is in flight. A view that is already
 * open is asked too: it may have been opened a moment ago. A shader that failed counts as done (the
 * shader table reports it). A timeout is an error with the last state in its message.
 */
import type { ExportReady } from '../host/protocol';

export type ExportViewDeps = {
  /** The output's `export.ready`. */
  ready: () => Promise<ExportReady>;
  setOpen: (open: boolean) => void;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  log: (level: 'info' | 'warn' | 'error', message: string) => void;
  pollMs?: number;
  timeoutMs?: number;
};

export const EXPORT_VIEW_TIMEOUT_MS = 60_000;
export const EXPORT_VIEW_POLL_MS = 250;

/**
 * Every export holds the view under its own lease (F6-R2): the view this code opened is closed
 * when the last lease is released, and a `release` of a lease never acquired does nothing (a
 * cancelled picker or a run that failed before gathering cannot close it under another export).
 * Acquires while another one waits share its wait.
 */
export type ExportView = {
  acquire: (lease: string) => Promise<void>;
  release: (lease: string) => Promise<void>;
};

export function createExportView(d: ExportViewDeps): ExportView {
  const pollMs = d.pollMs ?? EXPORT_VIEW_POLL_MS;
  const timeoutMs = d.timeoutMs ?? EXPORT_VIEW_TIMEOUT_MS;
  const holders = new Set<string>();
  let openedByUs = false;
  let settling: Promise<void> | null = null;

  const close = (): void => {
    if (!openedByUs) return;
    openedByUs = false;
    d.setOpen(false);
  };

  const release = async (lease: string): Promise<void> => {
    if (!holders.delete(lease)) return;
    if (holders.size === 0) close();
  };

  const settle = async (): Promise<void> => {
    let state = await d.ready();
    const opens = !state.stage3; // already open: the user's, or held by another lease
    if (opens) {
      openedByUs = true;
      d.log('info', 'Export: opening the Stage 3 view to compile its shaders...');
      d.setOpen(true);
    }
    const deadline = d.now() + timeoutMs;
    for (;;) {
      if (state.stage3 && state.compiling === 0 && state.pending.length === 0) return;
      if (d.now() >= deadline) {
        if (opens) close();
        const message = `Export: the Stage 3 view did not finish compiling within ${Math.round(timeoutMs / 1000)} s (open: ${state.stage3}, compiles running: ${state.compiling}, waiting for: ${state.pending.join(', ') || 'nothing'})${opens ? '; Stage 3 was closed again' : ''}`;
        d.log('error', message);
        throw new Error(message);
      }
      await d.sleep(pollMs);
      state = await d.ready();
    }
  };

  const acquire = async (lease: string): Promise<void> => {
    holders.add(lease);
    try {
      settling ??= settle().finally(() => {
        settling = null;
      });
      await settling;
    } catch (e) {
      await release(lease); // closes a view this code opened when nobody else holds it
      throw e;
    }
  };

  return { acquire, release };
}
