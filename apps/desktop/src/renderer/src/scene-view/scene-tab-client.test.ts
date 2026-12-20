import { describe, expect, it, vi } from 'vitest';
import type { EngineCommand } from '../host/protocol';
import type { PortLike } from '../host/scene-tab-stream';
import {
  attachCanvasSceneTabClient,
  createSceneTabClient,
  linkSceneTabClient,
  setViewSceneTabClient,
  statusSceneTabClient,
  subscribeFramesSceneTabClient,
  subscribeSceneTabClient,
} from './scene-tab-client';

function setup() {
  const sent: EngineCommand[] = [];
  const timers: Array<{ cb: () => void; on: boolean }> = [];
  const c = createSceneTabClient({
    send: (cmd) => sent.push(cmd),
    setTimeout: (cb) => {
      const t = { cb, on: true };
      timers.push(t);
      return t;
    },
    clearTimeout: (h) => void ((h as { on: boolean }).on = false),
  });
  const fire = () => {
    for (const t of timers.splice(0)) if (t.on) t.cb();
  };
  return { c, sent, fire };
}

function fakePort() {
  const listeners = new Map<string, Set<(e: MessageEvent) => void>>();
  const port = {
    posted: [] as unknown[],
    postMessage: (m: unknown) => void port.posted.push(m),
    addEventListener: (t: string, l: (e: MessageEvent) => void) => {
      if (!listeners.has(t)) listeners.set(t, new Set());
      listeners.get(t)!.add(l);
    },
    removeEventListener: (t: string, l: (e: MessageEvent) => void) =>
      void listeners.get(t)?.delete(l),
    start: () => {},
    close: vi.fn(),
    frame: (seq: number, width: number, height: number, cam?: unknown) => {
      const bitmap = { width, height, close: vi.fn() };
      for (const l of listeners.get('message') ?? [])
        l({ data: { type: 'frame', seq, width, height, sentAt: 0, bitmap, cam } } as MessageEvent);
      return bitmap;
    },
  };
  return port;
}

const set = (open: boolean, width = 1, height = 1): EngineCommand => ({
  type: 'sceneTab.set',
  open,
  width,
  height,
});

describe('scene tab client (SC08)', () => {
  it('show / hide go out at once, resizes debounced, nothing while unlinked', () => {
    const { c, sent, fire } = setup();
    setViewSceneTabClient(c, { width: 800, height: 450 });
    expect(sent).toEqual([]); // no link yet
    expect(statusSceneTabClient(c)).toBe('unlinked');
    const port = fakePort();
    linkSceneTabClient(c, port as unknown as PortLike);
    expect(sent).toEqual([set(true, 800, 450)]);
    expect(statusSceneTabClient(c)).toBe('waiting');
    setViewSceneTabClient(c, { width: 900, height: 450 });
    setViewSceneTabClient(c, { width: 1000, height: 450 });
    expect(sent.length).toBe(1);
    fire();
    expect(sent.at(-1)).toEqual(set(true, 1000, 450));
    expect(sent.length).toBe(2);
    // hidden: at once, and a pending resize is cancelled
    setViewSceneTabClient(c, { width: 1100, height: 450 });
    setViewSceneTabClient(c, null);
    fire();
    expect(sent.slice(2)).toEqual([set(false)]);
    expect(statusSceneTabClient(c)).toBe('hidden');
    setViewSceneTabClient(c, null);
    expect(sent.length).toBe(3);
    setViewSceneTabClient(c, { width: 1100, height: 450 });
    expect(sent.at(-1)).toEqual(set(true, 1100, 450));
  });

  it('frames are drawn into the canvas, acked; a new link re-sends the state and waits again', () => {
    const { c, sent } = setup();
    const ctx = { transferFromImageBitmap: vi.fn() };
    const canvas = {
      width: 300,
      height: 150,
      getContext: vi.fn(() => ctx),
    } as unknown as HTMLCanvasElement;
    attachCanvasSceneTabClient(c, canvas);
    expect(canvas.getContext).toHaveBeenCalledWith('bitmaprenderer');
    const one = fakePort();
    linkSceneTabClient(c, one as unknown as PortLike);
    setViewSceneTabClient(c, { width: 640, height: 360 });
    const b = one.frame(1, 320, 180);
    expect(ctx.transferFromImageBitmap).toHaveBeenCalledWith(b);
    expect([canvas.width, canvas.height]).toEqual([320, 180]);
    expect(b.close).not.toHaveBeenCalled();
    expect(one.posted).toEqual([{ type: 'ack', seq: 1 }]);
    expect(statusSceneTabClient(c)).toBe('live');
    expect(c.receiver.stats.size).toEqual({ width: 320, height: 180 });
    // output reloaded: link down, then a new link
    linkSceneTabClient(c, null);
    expect(one.close).toHaveBeenCalled();
    expect(statusSceneTabClient(c)).toBe('unlinked');
    const two = fakePort();
    const before = sent.length;
    linkSceneTabClient(c, two as unknown as PortLike);
    expect(sent.slice(before)).toEqual([set(true, 640, 360)]);
    expect(statusSceneTabClient(c)).toBe('waiting');
    // SC04: the frame's camera is kept for the gizmo, frame listeners run per frame
    const frames = vi.fn();
    const off = subscribeFramesSceneTabClient(c, frames);
    const id = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    two.frame(1, 320, 180, { view: id, proj: id, width: 320, height: 180 });
    expect(statusSceneTabClient(c)).toBe('live');
    expect(c.camera).toEqual({ view: id, proj: id, width: 320, height: 180 });
    expect(frames).toHaveBeenCalledTimes(1);
    off();
    linkSceneTabClient(c, two as unknown as PortLike);
    expect(c.camera).toBeNull(); // a new link: no camera until its first frame
    // no canvas (panel unmounted): the bitmap is closed, still acked
    attachCanvasSceneTabClient(c, null);
    const lost = two.frame(2, 320, 180);
    expect(lost.close).toHaveBeenCalled();
    expect(two.posted.at(-1)).toEqual({ type: 'ack', seq: 2 });
  });
});

describe('status listeners (WS01)', () => {
  it('a tab hidden and shown again at the same size tells its listeners (the status is live again)', () => {
    // WS01: the tab's status (useSyncExternalStore) depends on the view; frames notify only when
    // their size changes, so a tab hidden (another tab in front, a layout switch) and shown again
    // at the same size stayed "hidden" ("Waiting for output...") although frames were arriving
    const { c } = setup();
    const port = fakePort();
    linkSceneTabClient(c, port as unknown as PortLike);
    setViewSceneTabClient(c, { width: 640, height: 360 });
    port.frame(1, 640, 360);
    expect(statusSceneTabClient(c)).toBe('live');
    const seen: string[] = [];
    subscribeSceneTabClient(c, () => seen.push(statusSceneTabClient(c)));
    setViewSceneTabClient(c, null);
    expect(seen).toEqual(['hidden']);
    setViewSceneTabClient(c, { width: 640, height: 360 });
    port.frame(2, 640, 360);
    expect(seen).toEqual(['hidden', 'live']);
    // a resize while shown changes no status: no extra notification
    setViewSceneTabClient(c, { width: 700, height: 360 });
    expect(seen).toEqual(['hidden', 'live']);
  });
});

describe('the same client for the Game view tab (P404)', () => {
  it('sends gameTab.set instead of sceneTab.set', () => {
    const sent: EngineCommand[] = [];
    const c = createSceneTabClient({ send: (cmd) => void sent.push(cmd), command: 'gameTab.set' });
    linkSceneTabClient(c, {
      postMessage: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      close: () => {},
    });
    setViewSceneTabClient(c, { width: 640, height: 360 });
    setViewSceneTabClient(c, null);
    expect(sent).toEqual([
      { type: 'gameTab.set', open: true, width: 640, height: 360 },
      { type: 'gameTab.set', open: false, width: 1, height: 1 },
    ]);
  });
});
