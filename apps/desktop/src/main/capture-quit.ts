/**
 * Finalize an active recording before the app quits. The utility's `dispose()` path does not
 * wait for the recorder, so without this the clip could lose its footer (recoverable, but then
 * flagged `recovered`). The quit is held once (quit-hold.ts), `record-stop` is awaited (bounded),
 * the host is disposed, then the quit is re-issued.
 */
import { installQuitHold, type QuitApp, type QuitHoldOptions } from './quit-hold';

export type { QuitApp };

export interface QuitHost {
  request(body: { type: 'record-stop' }): Promise<unknown>;
  dispose(): void;
}

export type QuitFinalizerOptions = Partial<Omit<QuitHoldOptions, 'onPass'>>;

export function installQuitFinalizer(
  app: QuitApp,
  host: QuitHost,
  opts: QuitFinalizerOptions = {},
): void {
  // a rejected request (utility gone / unavailable) just means there is nothing to finalize
  installQuitHold(app, () => host.request({ type: 'record-stop' }), {
    ...opts,
    timeoutMs: opts.timeoutMs ?? 2000,
    onPass: () => host.dispose(),
  });
}
