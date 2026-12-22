/**
 * EDITOR window (F6-11, plan f6-export): an export needs the Stage 3 view open in the output
 * (its effect and field shaders are compiled only then). `acquire` opens the view when it is
 * closed and waits until the output's compile record is complete; `release` closes it again if
 * `acquire` was the one that opened it. Pure logic over injected deps (tested with fakes).
 *
 * "Complete" = the output reports the view open, no compile request is in flight, and the number
 * of shader table entries is the same on two polls in a row (the lanes and fields send their
 * compiles in a burst after the view opens; a quiet record with an unchanged table is the signal
 * that the burst is over). A timeout is an error with the last state in its message.
 */
export type ExportViewDeps = {
  /** The output's `export.settings` (only `stage3` and `compiling` are read). */
  settings: () => Promise<{ stage3: boolean; compiling: number }>;
  /** Number of entries in the output's shader table now. */
  tableSize: () => Promise<number>;
  setOpen: (open: boolean) => void;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  log: (level: 'info' | 'warn' | 'error', message: string) => void;
  pollMs?: number;
  timeoutMs?: number;
};

export const EXPORT_VIEW_TIMEOUT_MS = 60_000;
export const EXPORT_VIEW_POLL_MS = 250;
/** Polls in a row with nothing in flight and an unchanged table. */
const STABLE_POLLS = 2;

export type ExportView = { acquire: () => Promise<void>; release: () => Promise<void> };

export function createExportView(d: ExportViewDeps): ExportView {
  const pollMs = d.pollMs ?? EXPORT_VIEW_POLL_MS;
  const timeoutMs = d.timeoutMs ?? EXPORT_VIEW_TIMEOUT_MS;
  let openedByUs = false;

  const release = async (): Promise<void> => {
    if (!openedByUs) return;
    openedByUs = false;
    d.setOpen(false);
  };

  const acquire = async (): Promise<void> => {
    if ((await d.settings()).stage3) return; // already open: the user's, left as it is
    openedByUs = true;
    d.log('info', 'Export: opening the Stage 3 view to compile its shaders...');
    d.setOpen(true);
    const deadline = d.now() + timeoutMs;
    let last = -1;
    let stable = 0;
    for (;;) {
      await d.sleep(pollMs);
      const state = await d.settings();
      const size = await d.tableSize();
      stable = state.stage3 && state.compiling === 0 && size === last ? stable + 1 : 0;
      last = size;
      if (stable >= STABLE_POLLS) return;
      if (d.now() >= deadline) {
        await release();
        const message = `Export: the Stage 3 view did not finish compiling within ${Math.round(timeoutMs / 1000)} s (open: ${state.stage3}, compiles running: ${state.compiling}, shaders recorded: ${size}); Stage 3 was closed again`;
        d.log('error', message);
        throw new Error(message);
      }
    }
  };

  return { acquire, release };
}
