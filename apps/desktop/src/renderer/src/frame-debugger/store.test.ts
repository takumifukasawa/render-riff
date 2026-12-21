import { describe, expect, it, vi } from 'vitest';
import type { CapturePass, CaptureSnapshot, GraphCapture } from '@render-riff/render-graph';
import {
  captureFrameDebugger,
  createFrameDebuggerStore,
  fullSizeFrameDebugger,
  openPassFrameDebugger,
  selectPassFrameDebugger,
  setChannelFrameDebugger,
  shownSnapshot,
} from './store';

const snapshot = (pass: string, resource: string, w = 2, h = 1): CaptureSnapshot => ({
  pass,
  resource,
  format: 'rgba16float',
  srcWidth: w,
  srcHeight: h,
  width: w,
  height: h,
  data: new ArrayBuffer(w * h * 8),
});

const pass = (name: string, snapshots: number[]): CapturePass =>
  ({ name, queue: 'post', snapshots }) as unknown as CapturePass;

const capture = (): GraphCapture =>
  ({
    passes: [pass('meshes', [0, 1]), pass('bloom', [2]), pass('present', [])],
    snapshots: [
      snapshot('meshes', 'scene'),
      snapshot('meshes', 'gbuffer.normal'),
      snapshot('bloom', 'bloom'),
    ],
  }) as unknown as GraphCapture;

describe('frame debugger store', () => {
  it('nothing is requested until Capture; a capture selects the last pass with a snapshot', async () => {
    const request = vi.fn(async () => capture());
    const s = createFrameDebuggerStore(request);
    expect(request).not.toHaveBeenCalled();
    await captureFrameDebugger(s);
    expect(request).toHaveBeenCalledTimes(1);
    expect(s.state.status).toBe('ready');
    expect(s.state.selected).toBe(1);
    expect(shownSnapshot(s.state)!.resource).toBe('bloom');
  });

  it('keeps the selected pass by name and falls back to colour when a channel is missing', async () => {
    const s = createFrameDebuggerStore(async () => capture());
    await captureFrameDebugger(s);
    selectPassFrameDebugger(s, 0);
    setChannelFrameDebugger(s, 'normal');
    expect(shownSnapshot(s.state)!.resource).toBe('gbuffer.normal');
    await captureFrameDebugger(s);
    expect(s.state.selected).toBe(0);
    expect(s.state.channel).toBe('normal');
    selectPassFrameDebugger(s, 1);
    expect(s.state.channel).toBe('color');
  });

  it('a failed capture reports the error', async () => {
    const s = createFrameDebuggerStore(async () => {
      throw new Error('frame capture: the game view did not render within 5000 ms');
    });
    await captureFrameDebugger(s);
    expect(s.state.status).toBe('error');
    expect(s.state.error).toMatch(/did not render/);
  });

  it('"Full size" asks for the shown target only and shows it instead of the small one', async () => {
    const request = vi.fn(async (req: { only?: { pass: string; resource: string } }) =>
      req.only
        ? ({
            passes: [],
            snapshots: [snapshot('bloom', 'bloom', 960, 540)],
          } as unknown as GraphCapture)
        : capture(),
    );
    const s = createFrameDebuggerStore(request);
    await captureFrameDebugger(s);
    await fullSizeFrameDebugger(s);
    expect(request).toHaveBeenLastCalledWith({ only: { pass: 'bloom', resource: 'bloom' } });
    expect(shownSnapshot(s.state)!.width).toBe(960);
  });
});

describe('openPassFrameDebugger (F3-5)', () => {
  it('captures when there is no capture, then selects the pass by name', async () => {
    const request = vi.fn(async () => capture());
    const s = createFrameDebuggerStore(request);
    expect(await openPassFrameDebugger(s, 'bloom')).toEqual({ ok: true, pass: 'bloom' });
    expect(request).toHaveBeenCalledTimes(1);
    expect(s.state.selected).toBe(1);
  });

  it('reuses a fresh capture that has the pass; recaptures a stale one', async () => {
    let t = 1000;
    const request = vi.fn(async () => capture());
    const s = createFrameDebuggerStore(request, () => t);
    await captureFrameDebugger(s);
    t += 1000;
    await openPassFrameDebugger(s, 'meshes');
    expect(request).toHaveBeenCalledTimes(1);
    expect(s.state.selected).toBe(0);
    t += 60_000;
    await openPassFrameDebugger(s, 'bloom');
    expect(request).toHaveBeenCalledTimes(2);
    expect(s.state.selected).toBe(1);
  });

  it('says so when the pass is not in the capture (after one fresh capture)', async () => {
    const request = vi.fn(async () => capture());
    const s = createFrameDebuggerStore(request);
    const r = await openPassFrameDebugger(s, 'gizmo');
    expect(r.ok).toBe(false);
    expect(!r.ok && r.message).toMatch(/gizmo.*not in the captured frame/);
    expect(request).toHaveBeenCalledTimes(1);
    // an existing fresh capture without the pass is captured once more, then reported
    await openPassFrameDebugger(s, 'gizmo');
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('reports a failed capture', async () => {
    const s = createFrameDebuggerStore(async () => {
      throw new Error('no output');
    });
    const r = await openPassFrameDebugger(s, 'bloom');
    expect(r).toEqual({ ok: false, message: 'Capture failed: no output' });
  });
});
