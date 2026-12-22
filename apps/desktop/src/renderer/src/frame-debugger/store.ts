/**
 * Frame Debugger state (D401, editor side): the last capture and what the panel shows of it. One
 * store per editor page, shared by the bottom panel and its "Open large" centre tab (same data).
 * Plain data + functions; React reads it through `useFrameDebugger`.
 *
 * Cost: nothing runs until Capture (no polling, no subscription to the engine): a capture is ONE
 * `frameDebugger.capture` request whose reply carries the snapshot buffers (transferred, not
 * copied). A closed panel holds the last capture's buffers until the next one replaces them.
 */
import { useSyncExternalStore } from 'react';
import type { CaptureSnapshot, GraphCapture } from '@render-riff/render-graph';
import type { FrameCaptureRequest } from '../host/protocol';
import { channelSnapshot, passChannels, type Channel, type DisplaySettings } from './model';

export type FrameDebuggerState = {
  status: 'idle' | 'capturing' | 'ready' | 'error';
  error: string | null;
  capture: GraphCapture | null;
  /** Wall ms from the request to the reply (editor side). */
  roundTripMs: number | null;
  /** `now()` when the capture arrived (F3-5: an old capture is taken again before a link selects). */
  capturedAt: number | null;
  /** Index of the selected pass in `capture.passes`. */
  selected: number | null;
  channel: Channel;
  display: DisplaySettings;
  /** "Full size" read of one target (replaced by the next capture). */
  full: { pass: string; resource: string; snapshot: CaptureSnapshot } | null;
  fullStatus: 'idle' | 'loading' | 'error';
};

export type CaptureFn = (req: FrameCaptureRequest) => Promise<GraphCapture>;

export type FrameDebuggerStore = {
  state: FrameDebuggerState;
  readonly listeners: Set<() => void>;
  readonly request: CaptureFn;
  readonly now: () => number;
};

export function createFrameDebuggerStore(
  request: CaptureFn,
  now: () => number = () => performance.now(),
): FrameDebuggerStore {
  return {
    state: {
      status: 'idle',
      error: null,
      capture: null,
      roundTripMs: null,
      capturedAt: null,
      selected: null,
      channel: 'color',
      display: { exposure: 0, tonemap: 'clamp' },
      full: null,
      fullStatus: 'idle',
    },
    listeners: new Set(),
    request,
    now,
  };
}

function setState(s: FrameDebuggerStore, patch: Partial<FrameDebuggerState>): void {
  s.state = { ...s.state, ...patch };
  for (const l of [...s.listeners]) l();
}

export function subscribeFrameDebugger(s: FrameDebuggerStore, cb: () => void): () => void {
  s.listeners.add(cb);
  return () => void s.listeners.delete(cb);
}

/** The pass shown first: the last one with a snapshot (the final picture). */
function defaultPass(c: GraphCapture): number | null {
  for (let i = c.passes.length - 1; i >= 0; i--) if (c.passes[i]!.snapshots.length) return i;
  return c.passes.length ? 0 : null;
}

/** Capture one frame of the game view (a second click while one runs is ignored). */
export async function captureFrameDebugger(s: FrameDebuggerStore): Promise<void> {
  if (s.state.status === 'capturing') return;
  const t0 = s.now();
  setState(s, { status: 'capturing', error: null });
  try {
    const c = await s.request({});
    const prev =
      s.state.capture && s.state.selected !== null
        ? s.state.capture.passes[s.state.selected]
        : null;
    // keep the selected pass (by name) across captures
    const again = prev ? c.passes.findIndex((p) => p.name === prev.name) : -1;
    const selected = again >= 0 ? again : defaultPass(c);
    const pass = selected !== null ? c.passes[selected] : undefined;
    const channel =
      pass && passChannels(c, pass).includes(s.state.channel) ? s.state.channel : 'color';
    setState(s, {
      status: 'ready',
      capture: c,
      roundTripMs: s.now() - t0,
      capturedAt: s.now(),
      selected,
      channel,
      full: null,
      fullStatus: 'idle',
    });
  } catch (e) {
    setState(s, { status: 'error', error: e instanceof Error ? e.message : String(e) });
  }
}

export function selectPassFrameDebugger(s: FrameDebuggerStore, index: number): void {
  const c = s.state.capture;
  const p = c?.passes[index];
  if (!c || !p) return;
  const channel = passChannels(c, p).includes(s.state.channel) ? s.state.channel : 'color';
  setState(s, { selected: index, channel });
}

/** A capture older than this is taken again when another panel asks for a pass (F3-5). */
export const CAPTURE_STALE_MS = 10_000;

export type OpenPassResult = { ok: true; pass: string } | { ok: false; message: string };

/**
 * Select a pass by name for a link from another panel (Render Graph, F3-5). Captures first when
 * there is no capture, it is older than `CAPTURE_STALE_MS`, or it lacks the pass (the graph may
 * have changed since); a pass still absent from a fresh capture gives a message, not a throw.
 */
export async function openPassFrameDebugger(
  s: FrameDebuggerStore,
  name: string,
  /** Captures older than this are taken again (default `CAPTURE_STALE_MS`; 0 = always). */
  staleMs: number = CAPTURE_STALE_MS,
): Promise<OpenPassResult> {
  if (s.state.status === 'capturing')
    return { ok: false, message: 'A capture is running; try again when it is done.' };
  const find = () => s.state.capture?.passes.findIndex((p) => p.name === name) ?? -1;
  const at = s.state.capturedAt;
  const fresh = at !== null && s.now() - at <= staleMs;
  if (!fresh || find() < 0) {
    await captureFrameDebugger(s);
    if (s.state.status === 'error')
      return { ok: false, message: `Capture failed: ${s.state.error}` };
  }
  const i = find();
  if (i < 0)
    return {
      ok: false,
      message: `Pass "${name}" is not in the captured frame (the game view did not run it, or it has nothing to capture).`,
    };
  selectPassFrameDebugger(s, i);
  return { ok: true, pass: name };
}

export function setChannelFrameDebugger(s: FrameDebuggerStore, channel: Channel): void {
  setState(s, { channel });
}

export function setDisplayFrameDebugger(
  s: FrameDebuggerStore,
  patch: Partial<DisplaySettings>,
): void {
  setState(s, { display: { ...s.state.display, ...patch } });
}

/** The snapshot the preview shows now: the full-size read of it when there is one. */
export function shownSnapshot(state: FrameDebuggerState): CaptureSnapshot | null {
  const c = state.capture;
  const p = c && state.selected !== null ? c.passes[state.selected] : undefined;
  if (!c || !p) return null;
  const s = channelSnapshot(c, p, state.channel);
  if (!s) return null;
  const f = state.full;
  return f && f.pass === s.pass && f.resource === s.resource ? f.snapshot : s;
}

/** "Full size": read the shown target again at full resolution (one more capture of it). */
export async function fullSizeFrameDebugger(s: FrameDebuggerStore): Promise<void> {
  const shown = shownSnapshot(s.state);
  if (!shown || s.state.fullStatus === 'loading') return;
  setState(s, { fullStatus: 'loading' });
  try {
    const c = await s.request({ only: { pass: shown.pass, resource: shown.resource } });
    const snapshot = c.snapshots[0];
    if (!snapshot) throw new Error(`${shown.pass}/${shown.resource} was not captured`);
    setState(s, {
      full: { pass: shown.pass, resource: shown.resource, snapshot },
      fullStatus: 'idle',
    });
  } catch (e) {
    setState(s, { fullStatus: 'error', error: e instanceof Error ? e.message : String(e) });
  }
}

let store: FrameDebuggerStore | null = null;

/** The page's store (created on first use with `request`; later calls return it). */
export function getFrameDebugger(request?: CaptureFn, now?: () => number): FrameDebuggerStore {
  if (!store) {
    if (!request) throw new Error('getFrameDebugger: first call must supply the request');
    store = createFrameDebuggerStore(request, now);
  }
  return store;
}

/** Tests: forget the page's store. */
export function resetFrameDebuggerForTest(): void {
  store = null;
}

export function useFrameDebugger(s: FrameDebuggerStore): FrameDebuggerState {
  return useSyncExternalStore(
    (cb) => subscribeFrameDebugger(s, cb),
    () => s.state,
  );
}
