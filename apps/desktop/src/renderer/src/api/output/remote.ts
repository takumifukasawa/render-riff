/**
 * F5-R1: `remote.preset` recalls a remote.json preset from the Mac (remote/preset.ts, through
 * `recall`, the same function as the Remote panel's Presets). The live-output params of a preset are
 * not written from here (0021 G, S1c).
 *
 * The output window's `remote.get` (F5-8, shared/api/methods-remote.ts): the engine service's iPhone
 * remote status (the payload of `remote.state`, F5-7) plus the capture link this window last heard
 * and the last input's touch -> output latency (the Remote panel's formula,
 * remote-panel/model.ts `remoteLatencyMs`: `at - (t - clockOffsetMs)`).
 */
import type { RemoteGetResult, RemotePresetResult } from '../../../../shared/api/methods-remote';
import { createApiError } from '../../../../shared/api/protocol';
import type { RecallPreset } from '../../remote/preset';
import type { CaptureStatus } from '../../../../shared/capture';
import type { RemoteStateEvent } from '../../host/protocol';
import { outputRefusal } from '../output-params';
import { registerApiHandler, type ApiHandlerRegistry } from 'app-mcp-bridge/window';

export type RemoteApiSources = {
  /** The engine service's remote status (null: no remote wired in this window). */
  remote: () => RemoteStateEvent | null;
  /** The last capture status this window received (null: none yet). */
  capture: () => CaptureStatus | null;
  /** F5-R1: recall a remote.json preset (absent: no remote layout in this window). */
  recall?: RecallPreset;
};

const IDLE: RemoteStateEvent = {
  open: false,
  rev: 0,
  inputs: 0,
  dropped: 0,
  stale: 0,
  limited: 0,
  limitedOpen: 0,
  unsent: 0,
  problems: [],
  presets: [],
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
    presets: [...st.presets],
    lastInput: last ? { ...last } : null,
    latencyMs: last && offset !== null ? last.at - (last.t - offset) : null,
  };
}

export async function remotePresetApi(
  src: RemoteApiSources,
  params: unknown,
): Promise<RemotePresetResult> {
  const name = (params as { name?: unknown } | null)?.name;
  if (typeof name !== 'string' || name === '')
    throw createApiError('invalid', 'remote.preset takes {name}', { path: ['name'] });
  if (!src.recall) throw createApiError('noOutput', 'no remote layout in this window');
  const r = await src.recall(name, { fromApi: true });
  if (!r.ok && r.refusedOutput)
    throw outputRefusal(`preset "${name}"`, { warnings: r.warnings ?? [] });
  if (!r.ok) throw createApiError('invalid', r.message, { path: ['name'] });
  return { name: r.name, written: r.written, warnings: r.warnings };
}

export function registerOutputRemoteHandlers(
  api: ApiHandlerRegistry,
  src: RemoteApiSources,
): () => void {
  const offs = [
    registerApiHandler(api, 'remote.get', () => remoteGetApi(src)),
    registerApiHandler(api, 'remote.preset', (p) => remotePresetApi(src, p)),
  ];
  return () => offs.forEach((off) => off());
}
