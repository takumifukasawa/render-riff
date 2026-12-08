import { describe, expect, it, vi } from 'vitest';
import {
  createSceneTabOutput,
  linkSceneTabOutput,
  setSceneTabOutput,
  statsSceneTabOutput,
} from './scene-tab-output';
import type { Scene } from '@render-riff/scene';
import type { PortLike } from './scene-tab-stream';
import { rot, testEntity } from '@render-riff/scene/src/test-builders';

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

describe('scene tab output: editor parts per frame (SV02a)', () => {
  const view: number[] = Array.from({ length: 16 }, (_, i) => (i % 5 === 0 ? 1 : 0));
  view[14] = -5; // camera 5 m back along +Z, looking down -Z
  const proj = [1, 0, 0, 0, 0, 1.78, 0, 0, 0, 0, -1, -1, 0, 0, -0.1, 0];
  const cam = { view, proj, width: 640, height: 360 };
  const doc = {
    scene: {
      version: 5,
      entities: [
        testEntity({
          id: 'bulb',
          name: 'bulb',
          parent: null,
          transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
          role: 'light',
          sub: 'point',
          data: { color: [1, 1, 1], intensity: 1, range: 2 },
          components: [],
        }),
      ],
    },
    runtime: { version: 5, entities: [] },
  } as unknown as { scene: Scene; runtime: Scene };
  const state = {
    selected: ['bulb'],
    tool: 'move',
    space: 'world',
    gizmos: true,
    hover: null,
    active: null,
    piloted: null,
    viewport: { width: 640, height: 360 },
  };

  it('computed for each frame once the editor sent its state; a new link clears it', async () => {
    const { appSceneRegistry } = await import('../scene/app-registry');
    const { setStateSceneViewPartsOutput } = await import('./scene-view-parts-output');
    const t = createSceneTabOutput({
      createCanvas: () => fakeCanvas(),
      partsSource: () => ({ doc, registry: appSceneRegistry, playing: false }),
    });
    setSceneTabOutput(t, true, 640, 360);
    // SV02b: asked by the helper pass with the camera the frame is drawn with (not after it)
    t.surface!.onFrame(cam);
    expect(t.surface!.parts!(() => cam)).toBeNull();
    expect(t.surface!.viewportCss!()).toBeNull();
    // no state yet: nothing computed
    expect(statsSceneTabOutput(t)).toMatchObject({ parts: null, partsFrames: 0 });
    expect(setStateSceneViewPartsOutput(t.parts, state)).toBe(true);
    t.surface!.onFrame(cam);
    expect(statsSceneTabOutput(t).partsFrames).toBe(0); // the frame callback computes nothing
    const parts = t.surface!.parts!(() => cam);
    expect(t.surface!.viewportCss!()).toEqual({ width: 640, height: 360 });
    const st = statsSceneTabOutput(t);
    expect(st.parts).toBe(parts);
    expect(st.partsFrames).toBe(1);
    expect(st.parts?.gizmo?.target).toBe('bulb');
    expect(st.parts?.icons.map((i) => i.id)).toEqual(['bulb']);
    expect(st.parts?.lines.length).toBeGreaterThan(0);
    linkSceneTabOutput(t, null);
    expect(statsSceneTabOutput(t).parts).toBeNull();
    expect(t.parts.state).toBeNull();
  });
});
