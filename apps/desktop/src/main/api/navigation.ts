/**
 * A page's loading state as the port linker and the API bridge see it (R704, review: a blocked
 * navigation left the API at `noEditor` for good). `did-start-loading` fires before the
 * `will-navigate` guard can cancel a navigation (R703), so main marks the page gone at once (calls
 * fail fast) and, when the guard cancels the navigation, brings the page back: the page never
 * unloaded, so it is the same page that is "loaded" again.
 *
 * Events, in the order Electron gives them: `start` (did-start-loading), `blocked` (will-navigate
 * was cancelled), `stop` (did-stop-loading), `finished` (did-finish-load). Order-tolerant: a
 * `blocked` before its `start` counts too. Plain Node, no Electron.
 */
export type NavigationTracker = {
  /** did-start-loading: the page may be going away. */
  start(): void;
  /** The will-navigate guard cancelled a navigation. */
  blocked(): void;
  /** did-stop-loading. */
  stop(): void;
  /** did-finish-load: a load really happened (the normal `loaded` path runs). */
  finished(): void;
};

export function createNavigationTracker(o: {
  /** The page is going away (reload / navigation started). */
  gone: () => void;
  /** The navigation that made the page "gone" was cancelled: it is still the same live page. */
  restore: () => void;
  /** Is the page still loading (for the safety check after `blocked`)? */
  isLoading: () => boolean;
  /** Runs `fn` once the current event is handled (default: setImmediate). */
  later?: (fn: () => void) => void;
}): NavigationTracker {
  let goneNow = false;
  let wasBlocked = false;
  const later = o.later ?? ((fn: () => void) => void setImmediate(fn));
  const settle = () => {
    const restore = wasBlocked && goneNow;
    wasBlocked = false;
    if (!restore) return;
    goneNow = false;
    o.restore();
  };
  return {
    start() {
      goneNow = true;
      o.gone();
    },
    blocked() {
      wasBlocked = true;
      // a cancelled navigation may not report a stop: look once the events have run
      later(() => {
        if (!o.isLoading()) settle();
      });
    },
    stop: settle,
    finished() {
      // a real load: the normal path marks the page ready again; nothing to restore
      wasBlocked = false;
      goneNow = false;
    },
  };
}
