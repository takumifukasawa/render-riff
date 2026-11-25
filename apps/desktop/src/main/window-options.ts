export type Env = Record<string, string | undefined>;

export function isBackgroundMode(env: Env): boolean {
  return env['RENDER_RIFF_BACKGROUND'] === '1';
}

export interface WindowOptions {
  show: boolean;
  backgroundThrottling: boolean;
  /** Call win.showInactive() on ready-to-show instead of letting the window activate. */
  showInactiveOnReady: boolean;
}

/** Background mode: never activate/focus the app; keep rAF unthrottled for E2E/metrics. */
export function windowOptionsFor(env: Env): WindowOptions {
  const bg = isBackgroundMode(env);
  return { show: !bg, backgroundThrottling: !bg, showInactiveOnReady: bg };
}
