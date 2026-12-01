// SPIKE SV01 (dev-only): layout B, the engine in a dedicated worker that owns both canvases
// (OffscreenCanvas from transferControlToOffscreen: the output canvas lives in the child window's
// document, the scene-view canvas in the editor's dock). Started by spike/sv01.ts only.
import {
  createSv01Gpu,
  createSv01View,
  startSv01Loop,
  type Sv01Cfg,
  type Sv01Gpu,
  type Sv01Loop,
  type Sv01View,
} from './sv01-core';

type WorkerScope = {
  postMessage(m: unknown): void;
  onmessage: ((e: MessageEvent) => void) | null;
  requestAnimationFrame?: (cb: (t: number) => void) => number;
  cancelAnimationFrame?: (id: number) => void;
  navigator: Navigator;
};
const scope = self as unknown as WorkerScope;

let loop: Sv01Loop | null = null;
let kept: {
  start: (game: Sv01View | null) => Sv01Loop;
  gpu: Sv01Gpu;
} | null = null;

type Init = {
  type: 'init';
  game: OffscreenCanvas | null;
  scene: OffscreenCanvas | null;
  cfg: Sv01Cfg;
};

async function init(m: Init): Promise<void> {
  const hasRaf = typeof scope.requestAnimationFrame === 'function';
  const hasGpu = !!scope.navigator.gpu;
  try {
    if (!hasGpu) throw new Error('navigator.gpu missing in the worker');
    const gpu = await createSv01Gpu(scope.navigator.gpu, m.cfg.simN);
    const ctxOf = (c: OffscreenCanvas | null) =>
      c ? (c.getContext('webgpu') as GPUCanvasContext | null) : null;
    const gctx = ctxOf(m.game);
    const sctx = ctxOf(m.scene);
    const game = gctx ? createSv01View(gpu, gctx, false) : null;
    const scene = sctx ? createSv01View(gpu, sctx, true) : null;
    const raf = hasRaf
      ? (cb: (t: number) => void) => scope.requestAnimationFrame!(cb)
      : (cb: (t: number) => void) =>
          setTimeout(() => cb(performance.now()), 8) as unknown as number;
    const cancel = hasRaf
      ? (id: number) => scope.cancelAnimationFrame!(id)
      : (id: number) => clearTimeout(id);
    const start = (g: Sv01View | null) =>
      startSv01Loop({
        gpu,
        game: g,
        scene,
        raf,
        cancel,
        cfg: m.cfg,
        rafOrigin: performance.timeOrigin,
      });
    kept = { start, gpu };
    loop = start(game);
    gpu.device.lost.then(
      (info) => scope.postMessage({ type: 'lost', reason: info.reason, message: info.message }),
      () => {},
    );
    scope.postMessage({ type: 'ready', hasRaf, hasGpu, game: !!gctx, scene: !!sctx });
  } catch (e) {
    scope.postMessage({ type: 'error', hasRaf, hasGpu, error: String(e) });
  }
}

scope.onmessage = (e: MessageEvent) => {
  const m = e.data as { type: string; [k: string]: unknown };
  if (m.type === 'init') void init(m as unknown as Init);
  else if (m.type === 'input') loop?.input(m['x'] as number, m['y'] as number, m['t'] as number);
  else if (m.type === 'stats')
    scope.postMessage({ type: 'stats', id: m['id'], stats: loop?.stats() });
  else if (m.type === 'reset') loop?.reset();
  else if (m.type === 'cfg') loop?.setCfg(m['cfg'] as Partial<Sv01Cfg>);
  else if (m.type === 'game' && kept) {
    // the output window was closed (canvas null) or reopened (a new canvas): same device
    loop?.stop();
    const c = m['canvas'] as OffscreenCanvas | null;
    const ctx = c ? (c.getContext('webgpu') as GPUCanvasContext | null) : null;
    loop = kept.start(ctx ? createSv01View(kept.gpu, ctx, false) : null);
    if (c) {
      const l = loop;
      const poll = () => {
        const f = l.stats().firstFrameAbs;
        if (f) scope.postMessage({ type: 'game-first', id: m['id'], firstFrameAbs: f });
        else setTimeout(poll, 4);
      };
      poll();
    }
  } else if (m.type === 'stop') {
    loop?.stop();
    loop = null;
  }
};
