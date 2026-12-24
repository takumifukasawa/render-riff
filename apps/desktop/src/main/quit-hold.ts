/**
 * Holds the app's quit once until `job` settled (bounded): before-quit is prevented, the job runs,
 * then the quit is issued again and passes. Several holds work side by side: each issues the quit
 * when its own job is done, and the last one lets it through. A failed job never blocks quitting.
 * SV1: `event: 'will-quit'` holds after the windows closed (the pages' pagehide saves are on their
 * way then); `when` = hold only if there is something to wait for.
 */
export type QuitApp = {
  on(event: 'before-quit' | 'will-quit', cb: (e: { preventDefault(): void }) => void): void;
  quit(): void;
};

export type QuitHoldOptions = {
  timeoutMs: number;
  event?: 'before-quit' | 'will-quit';
  when?: () => boolean;
  /** Runs whenever this hold lets a quit pass (before the quit is issued again, and in it). */
  onPass?: () => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
};

export function installQuitHold(
  app: QuitApp,
  job: () => Promise<unknown>,
  opts: QuitHoldOptions,
): void {
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as NodeJS.Timeout));
  let state: 'running' | 'holding' | 'done' = 'running';
  app.on(opts.event ?? 'before-quit', (e) => {
    if (state === 'done' || (state === 'running' && opts.when?.() === false)) {
      opts.onPass?.();
      return;
    }
    e.preventDefault();
    if (state === 'holding') return;
    state = 'holding';
    let timer: unknown;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimer(resolve, opts.timeoutMs);
    });
    const settled = job().then(
      () => undefined,
      () => undefined,
    );
    void Promise.race([settled, timeout]).then(() => {
      clearTimer(timer);
      state = 'done';
      opts.onPass?.();
      app.quit();
    });
  });
}
