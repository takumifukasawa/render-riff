import { describe, expect, it, vi } from 'vitest';
import {
  createSceneTabOutput,
  linkSceneTabOutput,
  setSceneTabOutput,
  statsSceneTabOutput,
} from './scene-tab-output';
import type { PortLike } from './scene-tab-stream';

const fakeCanvas = () => ({ width: 300, height: 150, dataset: {} }) as unknown as HTMLCanvasElement;

function fakePort() {
  const listeners = new Set<(e: MessageEvent) => void>();
  const posted: unknown[] = [];
  return {
    posted,
    ack: (seq: number) =>
      listeners.forEach((l) => l({ data: { type: 'ack', seq } } as MessageEvent)),
    postMessage: vi.fn((m: unknown) => void posted.push(m)),
    addEventListener: (_t: string, l: (e: MessageEvent) => void) => void listeners.add(l),
    removeEventListener: (_t: string, l: (e: MessageEvent) => void) => void listeners.delete(l),
    start: () => {},
    close: vi.fn(),
  };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('scene tab output (SC08)', () => {
  it('open -> a surface with the asked size; resize keeps it; hide removes it', () => {
    const canvases: HTMLCanvasElement[] = [];
    const t = createSceneTabOutput({
      createCanvas: () => {
        const c = fakeCanvas();
        canvases.push(c);
        return c;
      },
    });
    expect(setSceneTabOutput(t, true, 960, 540)).toBe(true);
    const surface = t.surface!;
    expect(surface.canvas).toBe(canvases[0]);
    expect(surface.size()).toEqual({ width: 960, height: 540 });
    // a size change alone: same surface, the view reads the new size next frame
    expect(setSceneTabOutput(t, true, 1200, 300)).toBe(false);
    expect(t.surface).toBe(surface);
    expect(surface.size()).toEqual({ width: 1200, height: 300 });
    // invalid sizes are ignored (the last good one stays)
    expect(setSceneTabOutput(t, true, Number.NaN, 300)).toBe(false);
    expect(surface.size()).toEqual({ width: 1200, height: 300 });
    expect(setSceneTabOutput(t, false, 1200, 300)).toBe(true);
    expect(t.surface).toBeNull();
    // opened again: a fresh canvas
    setSceneTabOutput(t, true, 10, 10);
    expect(canvases.length).toBe(2);
  });

  it('opening with an invalid size or without a document does nothing', () => {
    const t = createSceneTabOutput({ createCanvas: () => fakeCanvas() });
    expect(setSceneTabOutput(t, true, 0, 0)).toBe(false);
    expect(t.open).toBe(false);
    const none = createSceneTabOutput({ createCanvas: () => null });
    expect(setSceneTabOutput(none, true, 10, 10)).toBe(false);
    expect(none.open).toBe(false);
  });

  it('frames go out only while open, on the current link; a new link closes the tab', async () => {
    const snapshot = vi.fn(
      async () => ({ width: 1, height: 1, close: vi.fn() }) as unknown as ImageBitmap,
    );
    const t = createSceneTabOutput({ createCanvas: () => fakeCanvas(), snapshot });
    const one = fakePort();
    expect(linkSceneTabOutput(t, one as unknown as PortLike)).toBe(false);
    setSceneTabOutput(t, true, 300, 150);
    const s1 = t.surface!;
    s1.onFrame(null);
    s1.onFrame(null);
    s1.onFrame(null); // 2 in flight: dropped
    await flush();
    expect(statsSceneTabOutput(t)).toMatchObject({ open: true, sent: 2, dropped: 1, inFlight: 2 });
    one.ack(1);
    expect(statsSceneTabOutput(t)).toMatchObject({ acked: 1, inFlight: 1 });
    // hidden: a stale surface (the view still holds it this frame) sends nothing
    setSceneTabOutput(t, false, 300, 150);
    s1.onFrame(null);
    await flush();
    expect(statsSceneTabOutput(t).sent).toBe(2);
    // new link: old port closed, tab closed until the editor asks again
    setSceneTabOutput(t, true, 300, 150);
    const two = fakePort();
    expect(linkSceneTabOutput(t, two as unknown as PortLike)).toBe(true);
    expect(one.close).toHaveBeenCalled();
    expect(t.surface).toBeNull();
    expect(statsSceneTabOutput(t)).toMatchObject({ open: false, inFlight: 0, canvas: null });
  });
});
