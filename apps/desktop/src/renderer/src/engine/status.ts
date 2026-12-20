// Engine status shape + its user-facing text. Pure (no GPU, no Engine instance): the UI formats
// `engine.status` events with it (EngineView, diagnostics).
export type EngineStatus =
  | { state: 'idle' }
  | { state: 'initializing' }
  | { state: 'ready' }
  | { state: 'running' }
  | { state: 'stopped' }
  | { state: 'error'; message: string }
  /** The device was lost and the host is bringing up a new one (T410): the picture comes back. */
  | { state: 'recovering'; reason: string; message: string }
  /** Recovery gave up (no adapter after several tries): restart the app. */
  | { state: 'device-lost'; reason: string; message: string }
  | { state: 'disposed' }
  /** Editor side only: the output window is closed or reloading (no link until it is back). */
  | { state: 'unlinked'; reason: string };

/** User-facing text for a lost device (status line and the diagnostics panel). */
export function deviceLostText(lost: { reason: string; message: string }): string {
  return `GPU device lost: ${lost.reason}${lost.message ? ` (${lost.message})` : ''} — restart the app`;
}

/** Status line text (EngineView). */
export function describeStatus(s: EngineStatus): string {
  switch (s.state) {
    case 'error':
      return `error: ${s.message}`;
    case 'recovering':
      return `GPU device lost: ${s.reason}; recovering`;
    case 'device-lost':
      return deviceLostText(s);
    case 'unlinked':
      return `output window offline: ${s.reason}`;
    default:
      return s.state;
  }
}
