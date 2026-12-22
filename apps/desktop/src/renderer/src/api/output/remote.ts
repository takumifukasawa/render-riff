/**
 * The output window's `remote.get` (F5-8, shared/api/methods-remote.ts): the engine service's iPhone
 * remote status (the payload of `remote.state`, F5-7) plus the capture link this window last heard
 * and the last input's touch -> output latency (the Remote panel's formula,
 * remote-panel/model.ts `remoteLatencyMs`: `at - (t - clockOffsetMs)`).
 */
import type { RemoteGetResult } from '../../../../shared/api/methods-remote';
import type { CaptureStatus } from '../../../../shared/capture';
import type { RemoteStateEvent } from '../../host/protocol';
import { registerApiHandler, type ApiHandlerRegistry } from '../registry';

export type RemoteApiSources = {
  /** The engine service's remote status (null: no remote wired in this window). */
  remote: () => RemoteStateEvent | null;
  /** The last capture status this window received (null: none yet). */
  capture: () => CaptureStatus | null;
};

const IDLE: RemoteStateEvent = {
  open: false,
  rev: 0,
  inputs: 0,
  dropped: 0,
  stale: 0,
  limited: 0,
  limitedOpen: 0,
  problems: [],
  lastInput: null,
};

export function remoteGetApi(src: RemoteApiSources): RemoteGetResult {
  const s = src.remote();
  const c = src.capture();
  const st = s ?? IDLE;
  const offset = c?.stats.clockOffsetMs ?? null;
  const last = st.lastInput;
  return {
    available: s !== null,
    link: c ? { state: c.state, kind: c.link } : null,
    ...st,
    problems: [...st.problems],
    lastInput: last ? { ...last } : null,
    latencyMs: last && offset !== null ? last.at - (last.t - offset) : null,
  };
}

export function registerOutputRemoteHandlers(
  api: ApiHandlerRegistry,
  src: RemoteApiSources,
): () => void {
  return registerApiHandler(api, 'remote.get', () => remoteGetApi(src));
}
