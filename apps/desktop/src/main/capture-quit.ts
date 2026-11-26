/**
 * Finalize an active recording before the app quits. The utility's `dispose()` path does not
 * wait for the recorder, so without this the clip could lose its footer (recoverable, but then
 * flagged `recovered`). before-quit is held once, `record-stop` is awaited (bounded), the host is
 * disposed, then the quit is re-issued.
 */
export interface QuitApp {
  on(event: 'before-quit', cb: (e: { preventDefault(): void }) => void): void;
  quit(): void;
}

export interface QuitHost {
  request(body: { type: 'record-stop' }): Promise<unknown>;
  dispose(): void;
}

export interface QuitFinalizerOptions {
  timeoutMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
}

export function installQuitFinalizer(
  app: QuitApp,
  host: QuitHost,
  opts: QuitFinalizerOptions = {},
): void {
  const timeoutMs = opts.timeoutMs ?? 2000;
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as NodeJS.Timeout));
  let state: 'running' | 'finalizing' | 'done' = 'running';
  app.on('before-quit', (e) => {
    if (state === 'done') {
      host.dispose();
      return;
    }
    e.preventDefault();
    if (state === 'finalizing') return;
    state = 'finalizing';
    let timer: unknown;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimer(resolve, timeoutMs);
    });
    // A rejected request (utility gone / unavailable) just means there is nothing to finalize.
    const stopped = host.request({ type: 'record-stop' }).then(
      () => undefined,
      () => undefined,
    );
    void Promise.race([stopped, timeout]).then(() => {
      clearTimer(timer);
      state = 'done';
      host.dispose();
      app.quit();
    });
  });
}
