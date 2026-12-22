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

/**
 * Every export holds the view under its own lease (F6-R2): the view this code opened is closed
 * when the last lease is released, and a `release` of a lease never acquired does nothing (a
 * cancelled picker or a run that failed before gathering cannot close it under another export).
 * Acquires while the view is being opened wait for the same compiles.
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
  let opening: Promise<void> | null = null;

  const close = (): void => {
    if (!openedByUs) return;
    openedByUs = false;
    d.setOpen(false);
  };

  const release = async (lease: string): Promise<void> => {
    if (!holders.delete(lease)) return;
    if (holders.size === 0) close();
  };

  const open = async (): Promise<void> => {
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
        close();
        const message = `Export: the Stage 3 view did not finish compiling within ${Math.round(timeoutMs / 1000)} s (open: ${state.stage3}, compiles running: ${state.compiling}, shaders recorded: ${size}); Stage 3 was closed again`;
        d.log('error', message);
        throw new Error(message);
      }
    }
  };

  const acquire = async (lease: string): Promise<void> => {
    holders.add(lease);
    try {
      if (opening) return await opening;
      if (openedByUs) return; // open and settled for another lease
      opening = open().finally(() => {
        opening = null;
      });
      await opening;
    } catch (e) {
      holders.delete(lease);
      throw e;
    }
  };

  return { acquire, release };
}
