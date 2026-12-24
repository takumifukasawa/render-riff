/**
 * Holds the app's quit once until `job` settled (bounded): before-quit is prevented, the job runs,
 * then the quit is issued again and passes. Several holds work side by side: each issues the quit
 * when its own job is done, and the last one lets it through. A failed job never blocks quitting.
 * SV1: `event: 'will-quit'` holds after the windows closed (the pages' pagehide saves are on their
 * way then); `when` = hold only if there is something to wait for.
 *
 * MS1: the holds of a quit that may still be cancelled are put on a `QuitGate`, not on the app: they
 * hear of `before-quit` only once the gate's question let it go on.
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

export type QuitGate = QuitApp & {
  /** The quit goes on (for good): nothing may ask or hold the windows any more. */
  passed(): boolean;
  /** A quit was asked for and waits for the question. */
  pending(): boolean;
  /** Quit without the question, also while it is open. */
  quitNow(): void;
};

/**
 * MS1: every quit is asked about first: `ask` resolves false to stay (nothing was held or flushed;
 * the next quit asks again), anything else goes on. It calls `asking` once the user really has a
 * question to answer: from then on another quit (a second Cmd+Q) goes on without the answer.
 * `skip`: this quit is not asked about.
 */
export function createQuitGate(
  app: QuitApp,
  ask: (asking: () => void) => Promise<boolean>,
  skip: () => boolean = () => false,
): QuitGate {
  const held: ((e: { preventDefault(): void }) => void)[] = [];
  let state: 'idle' | 'checking' | 'asking' | 'passed' = 'idle';
  const isPassed = () => state === 'passed';
  app.on('before-quit', (e) => {
    if (state === 'asking' || skip()) state = 'passed';
    if (isPassed()) {
      for (const cb of held) cb(e);
      return;
    }
    e.preventDefault();
    if (state === 'checking') return;
    state = 'checking';
    const asking = () => {
      if (state === 'checking') state = 'asking';
    };
    void ask(asking)
      .catch(() => true)
      .then((go) => {
        if (isPassed()) return; // decided by a second quit meanwhile
        state = go ? 'passed' : 'idle';
        if (go) app.quit();
      });
  });
  return {
    on: (event, cb) => {
      if (event === 'before-quit') held.push(cb);
      else app.on(event, cb);
    },
    quit: () => app.quit(),
    passed: isPassed,
    pending: () => state === 'checking' || state === 'asking',
    quitNow: () => {
      state = 'passed';
      app.quit();
    },
  };
}
