import { describe, expect, it, vi } from 'vitest';
import type { CapturePass, CaptureSnapshot, GraphCapture } from '@render-riff/render-graph';
import {
  captureFrameDebugger,
  createFrameDebuggerStore,
  fullSizeFrameDebugger,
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
