export type Env = Record<string, string | undefined>;

export function isBackgroundMode(env: Env): boolean {
  const flag = env['RENDER_RIFF_BACKGROUND'];
  if (flag === '1') return true;
  if (flag === '0') return false; // explicit human opt-out inside a Claude Code terminal
  // Claude Code sets CLAUDECODE in every agent shell; never steal focus from agents.
  return !!env['CLAUDECODE'];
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
