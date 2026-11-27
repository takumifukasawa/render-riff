// Engine status shape + its user-facing text. Pure (no GPU, no Engine instance): the UI formats
// `engine.status` events with it (EngineView, diagnostics).
export type EngineStatus =
  | { state: 'idle' }
  | { state: 'initializing' }
  | { state: 'ready' }
  | { state: 'running' }
  | { state: 'stopped' }
  | { state: 'error'; message: string }
  | { state: 'device-lost'; reason: string; message: string }
  | { state: 'disposed' };

/** User-facing text for a lost device (status line and the diagnostics panel). */
export function deviceLostText(lost: { reason: string; message: string }): string {
  return `GPU device lost: ${lost.reason}${lost.message ? ` (${lost.message})` : ''} — restart the app`;
}

/** Status line text (EngineView). */
export function describeStatus(s: EngineStatus): string {
  switch (s.state) {
    case 'error':
      return `error: ${s.message}`;
    case 'device-lost':
      return deviceLostText(s);
    default:
      return s.state;
  }
}
