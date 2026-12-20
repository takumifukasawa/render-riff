// SPIKE SV01 (dev-only, VITE_SPIKE_ONEENGINE=1 build + RENDER_RIFF_SPIKE_ONEENGINE=1 main): one
// engine, several views (decision 0014 Q142, draft 0018). Replaces the app UI in both windows.
// Layouts measured from e2e/spike-one-engine.spike.ts through `window.__sv01Spike`:
//   A  the engine on the EDITOR's main thread; the output canvas lives in a same-origin
//      `window.open` child of the editor; the scene-view canvas is in the editor page.
//   B  the engine in a dedicated worker owning both canvases (transferControlToOffscreen; the
//      output canvas is created in the child window's document).
//   T  today: the separate output window (own renderer process, own device) renders both views
//      and streams the scene view to the editor as transferred ImageBitmaps (SC07 / SC08).
// Editor main-thread loads: typing in a CodeMirror view, a React re-render burst, a 50 ms long task
// every 100 ms. Findings: docs/references/one-engine-views-spike.md.
import { EditorView, highlightActiveLine, lineNumbers, drawSelection } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import { history } from '@codemirror/commands';
import { StreamLanguage, syntaxHighlighting, defaultHighlightStyle } from '@codemirror/language';
import { c as cLike } from '@codemirror/legacy-modes/mode/clike';
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { ENGINE_PORT_TAG } from '../../../shared/app-windows';
import {
  absNow,
  createSv01Gpu,
  createSv01View,
  intervalsOf,
  startSv01Loop,
  summarize,
  type Sv01Cfg,
  type Sv01Gpu,
  type Sv01Loop,
  type Sv01Stats,
  type Sv01View,
} from './sv01-core';

export type Sv01Mode = 'A' | 'B' | 'T';
export type Sv01Setup = Sv01Cfg & {
  mode: Sv01Mode;
  out: [number, number];
  scene: [number, number];
  /** A only: whose rAF drives the frame. */
  driver?: 'child' | 'editor';
};
export type Sv01Load = 'typing' | 'react' | 'longtask';

const CHILD_NAME = 'sv01-output';
const SCENE_CSS = [640, 360] as const;

type Remote = { stats(): Promise<Sv01Stats | null>; send(m: unknown): void };

type EditorState1 = {
  mode: Sv01Mode | null;
  child: Window | null;
  childReused: boolean;
  gpu: Sv01Gpu | null;
  loop: Sv01Loop | null;
  sceneView: Sv01View | null;
  worker: Worker | null;
  remote: Remote | null;
  sceneCanvas: HTMLCanvasElement | null;
  /** T: input -> the editor drew the received picture. */
  latShown: number[];
  received: number;
  setup: Sv01Setup | null;
  setupStartAbs: number;
  workerInfo: unknown;
};

const S: EditorState1 = {
  mode: null,
  child: null,
  childReused: false,
  gpu: null,
  loop: null,
  sceneView: null,
  worker: null,
  remote: null,
  sceneCanvas: null,
  latShown: [],
  received: 0,
  setup: null,
  setupStartAbs: 0,
  workerInfo: null,
};

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  css: string,
): HTMLElementTagNameMap[K] {
  const e = doc.createElement(tag);
  e.style.cssText = css;
  return e;
}

/** The output child window (A / B): opened once, re-adopted by name after an editor reload. */
function openChild(out: [number, number]): { win: Window; canvas: HTMLCanvasElement } {
  const win = window.open('', CHILD_NAME, 'width=640,height=360');
  if (!win) throw new Error('window.open returned null');
  const doc = win.document;
  S.childReused = !!doc.getElementById('sv01-out');
  doc.getElementById('sv01-out')?.remove();
  doc.body.style.cssText = 'margin:0;background:black;overflow:hidden';
  const canvas = el(doc, 'canvas', 'width:100vw;height:100vh;display:block');
  canvas.id = 'sv01-out';
  canvas.width = out[0];
  canvas.height = out[1];
  doc.body.appendChild(canvas);
  return { win, canvas };
}

function makeSceneCanvas(size: [number, number]): HTMLCanvasElement {
  S.sceneCanvas?.remove();
  const c = el(
    document,
    'canvas',
    `position:absolute;left:0;top:0;width:${SCENE_CSS[0]}px;height:${SCENE_CSS[1]}px`,
  );
  c.id = 'sv01-scene';
  c.width = size[0];
  c.height = size[1];
  document.body.appendChild(c);
  c.addEventListener('pointermove', (e) => {
    const r = c.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * 2 - 1;
    const y = 1 - ((e.clientY - r.top) / r.height) * 2;
    const aspect = r.width / r.height;
    sendInput(x * aspect * 1.6, y * 1.6, performance.timeOrigin + e.timeStamp);
  });
  S.sceneCanvas = c;
  return c;
}

function sendInput(x: number, y: number, t: number): void {
  if (S.mode === 'A') S.loop?.input(x, y, t);
  else if (S.mode === 'B') S.worker?.postMessage({ type: 'input', x, y, t });
  else if (S.mode === 'T') S.remote?.send({ type: 'input', x, y, t });
}

function workerRequest<T>(
  w: Worker,
  msg: Record<string, unknown>,
  reply: string,
  transfer: Transferable[] = [],
): Promise<T> {
  const id = Math.random();
  return new Promise((resolve) => {
    const on = (e: MessageEvent) => {
      const d = e.data as { type: string; id?: number };
      if (d.type === reply && (d.id === undefined || d.id === id)) {
        w.removeEventListener('message', on);
        resolve(d as T);
      }
    };
    w.addEventListener('message', on);
    w.postMessage({ ...msg, id }, transfer);
  });
}

/** T: the editor's ends of the link (protocol, frames), from the app's own linker. */
function linkPorts(): Promise<[MessagePort, MessagePort]> {
  return new Promise((resolve) => {
    const on = (e: MessageEvent) => {
      const d = e.data as { type?: unknown } | null;
      if (e.source !== window || d?.type !== ENGINE_PORT_TAG) return;
      if (!e.ports[0] || !e.ports[1]) return;
      window.removeEventListener('message', on);
      resolve([e.ports[0], e.ports[1]]);
    };
    window.addEventListener('message', on);
    window.api?.engine?.requestPort();
  });
}

let linkP: Promise<[MessagePort, MessagePort]> | null = null;

async function setup(cfg: Sv01Setup): Promise<unknown> {
  await teardown(false);
  S.setup = cfg;
  S.mode = cfg.mode;
  S.setupStartAbs = absNow();
  S.latShown = [];
  S.received = 0;
  const scene = makeSceneCanvas(cfg.scene);
  if (cfg.mode === 'A') {
    const { win, canvas } = openChild(cfg.out);
    S.child = win;
    const gpu = await createSv01Gpu(navigator.gpu, cfg.simN);
    S.gpu = gpu;
    const gctx = canvas.getContext('webgpu') as GPUCanvasContext | null;
    const sctx = scene.getContext('webgpu');
    if (!gctx || !sctx) throw new Error('no webgpu context');
    S.sceneView = createSv01View(gpu, sctx, true);
    startA(createSv01View(gpu, gctx, false), cfg);
  } else if (cfg.mode === 'B') {
    const { win, canvas } = openChild(cfg.out);
    S.child = win;
    const w = new Worker(new URL('./sv01-worker.ts', import.meta.url), { type: 'module' });
    S.worker = w;
    w.addEventListener('error', (e) => console.log(`[SV01] worker error ${e.message}`));
    let game: OffscreenCanvas | null = null;
    let transferErr = '';
    try {
      game = canvas.transferControlToOffscreen();
    } catch (e) {
      transferErr = String(e);
    }
    const sceneOc = scene.transferControlToOffscreen();
    const transfer: Transferable[] = [sceneOc];
    if (game) transfer.push(game);
    const readyP = new Promise<unknown>((resolve) => {
      const on = (e: MessageEvent) => {
        const d = e.data as { type: string };
        if (d.type === 'ready' || d.type === 'error') {
          w.removeEventListener('message', on);
          resolve(d);
        }
      };
      w.addEventListener('message', on);
    });
    let postErr = '';
    try {
      w.postMessage({ type: 'init', game, scene: sceneOc, cfg: pickCfg(cfg) }, transfer);
    } catch (e) {
      postErr = String(e);
    }
    S.workerInfo = { transferErr, postErr, reply: await readyP };
  } else {
    linkP ??= linkPorts();
    const [msg, frames] = await linkP;
    const ctx = scene.getContext('bitmaprenderer');
    frames.onmessage = (e: MessageEvent) => {
      const d = e.data as { bitmap: ImageBitmap; inputAbs: number };
      ctx?.transferFromImageBitmap(d.bitmap);
      S.received++;
      if (d.inputAbs) S.latShown.push(absNow() - d.inputAbs);
      frames.postMessage({ type: 'ack' });
    };
    const pending = new Map<number, (s: Sv01Stats | null) => void>();
    msg.onmessage = (e: MessageEvent) => {
      const d = e.data as { type: string; id: number; stats: Sv01Stats | null };
      if (d.type === 'stats') pending.get(d.id)?.(d.stats);
    };
    S.remote = {
      send: (m) => msg.postMessage(m),
      stats: () =>
        new Promise((resolve) => {
          const id = Math.random();
          pending.set(id, resolve);
          msg.postMessage({ type: 'stats', id });
        }),
    };
    msg.postMessage({ type: 'start', cfg: { ...pickCfg(cfg), out: cfg.out, scene: cfg.scene } });
  }
  return info();
}

function pickCfg(c: Sv01Setup): Sv01Cfg {
  return { simN: c.simN, simK: c.simK, sceneView: c.sceneView, divisor: c.divisor };
}

function startA(game: Sv01View, cfg: Sv01Setup): void {
  const child = S.child!;
  const byChild = (cfg.driver ?? 'child') === 'child';
  S.loop = startSv01Loop({
    gpu: S.gpu!,
    game,
    scene: S.sceneView,
    raf: byChild ? (cb) => child.requestAnimationFrame(cb) : (cb) => requestAnimationFrame(cb),
    cancel: byChild ? (id) => child.cancelAnimationFrame(id) : (id) => cancelAnimationFrame(id),
    cfg: pickCfg(cfg),
    rafOrigin: byChild ? child.performance.timeOrigin : performance.timeOrigin,
  });
}

/** Close the output child and open it again (A / B): ms until its first frame. */
async function reopenOutput(): Promise<unknown> {
  const cfg = S.setup!;
  const t0 = absNow();
  if (S.mode === 'A') {
    S.loop?.stop();
    S.child?.close();
    await new Promise((r) => setTimeout(r, 200));
    const t1 = absNow();
    const { win, canvas } = openChild(cfg.out);
    S.child = win;
    const gctx = canvas.getContext('webgpu') as GPUCanvasContext;
    startA(createSv01View(S.gpu!, gctx, false), cfg);
    const first = await waitFirst(() => S.loop!.stats().firstFrameAbs);
    return { closedMs: t1 - t0, reopenToFirstFrameMs: first - t1 };
  }
  if (S.mode === 'B') {
    S.worker!.postMessage({ type: 'game', canvas: null });
    S.child?.close();
    await new Promise((r) => setTimeout(r, 200));
    const t1 = absNow();
    const { win, canvas } = openChild(cfg.out);
    S.child = win;
    const oc = canvas.transferControlToOffscreen();
    const r = await workerRequest<{ firstFrameAbs: number }>(
      S.worker!,
      { type: 'game', canvas: oc },
      'game-first',
      [oc],
    );
    return { reopenToFirstFrameMs: r.firstFrameAbs - t1 };
  }
  return null;
}

function waitFirst(get: () => number): Promise<number> {
  return new Promise((resolve) => {
    const poll = () => {
      const v = get();
      if (v) resolve(v);
      else setTimeout(poll, 4);
    };
    poll();
  });
}

async function teardown(closeChild: boolean): Promise<void> {
  stopLoads();
  S.loop?.stop();
  S.loop = null;
  if (S.worker) {
    S.worker.postMessage({ type: 'stop' });
    S.worker.terminate();
    S.worker = null;
  }
  if (S.remote) S.remote.send({ type: 'stop' });
  S.remote = null;
  if (closeChild) {
    S.child?.close();
    S.child = null;
  }
  S.gpu?.device.destroy();
  S.gpu = null;
  S.sceneView = null;
  S.mode = null;
  await new Promise((r) => setTimeout(r, 100));
}

async function rawStats(): Promise<Sv01Stats | null> {
  if (S.mode === 'A') return S.loop?.stats() ?? null;
  if (S.mode === 'B' && S.worker)
    return (await workerRequest<{ stats: Sv01Stats | null }>(S.worker, { type: 'stats' }, 'stats'))
      .stats;
  if (S.mode === 'T' && S.remote) return S.remote.stats();
  return null;
}

/** Measures for `ms`: output frame intervals, CPU / GPU per frame, input -> drawn latencies. */
async function measure(ms: number): Promise<unknown> {
  if (S.mode === 'A') S.loop?.reset();
  else if (S.mode === 'B') S.worker?.postMessage({ type: 'reset' });
  else S.remote?.send({ type: 'reset' });
  S.latShown = [];
  loadTasks = [];
  const editorRaf: number[] = [];
  let on = true;
  const tick = (t: number) => {
    editorRaf.push(t);
    if (on) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  await new Promise((r) => setTimeout(r, ms));
  on = false;
  const st = await rawStats();
  if (!st) return null;
  const r2 = (s: ReturnType<typeof summarize>) => ({
    n: s.n,
    p50: +s.p50.toFixed(2),
    p95: +s.p95.toFixed(2),
    max: +s.max.toFixed(2),
  });
  const iv = intervalsOf(st.frames);
  return {
    output: { ...r2(iv), fps: +iv.fps.toFixed(1), twoVsync: iv.twoVsync, over2: iv.over2 },
    editorRaf: (() => {
      const e = intervalsOf(editorRaf);
      return { ...r2(e), over2: e.over2 };
    })(),
    cpu: r2(summarize(st.cpu)),
    gpu: r2(summarize(st.gpu)),
    latSubmit: r2(summarize(st.latSubmit)),
    latDone: r2(summarize(st.latDone)),
    latShown: r2(summarize(S.latShown)),
    loadTask: r2(summarize(loadTasks)),
  };
}

function info(): unknown {
  return {
    mode: S.mode,
    childReused: S.childReused,
    worker: S.workerInfo,
    dpr: devicePixelRatio,
    sinceNavStartMs: S.setupStartAbs - performance.timeOrigin,
  };
}

// ---- editor main-thread loads ----
let loadStops: Array<() => void> = [];
/** Duration of each load task (one keystroke transaction, one React commit, one long task). */
let loadTasks: number[] = [];
const timed = (f: () => void) => () => {
  const t0 = performance.now();
  f();
  loadTasks.push(performance.now() - t0);
};

function stopLoads(): void {
  for (const s of loadStops) s();
  loadStops = [];
}

function glslDoc(lines: number): string {
  const out: string[] = [];
  for (let i = 0; i < lines; i++)
    out.push(
      i % 7 === 0
        ? `vec3 fn${i}(vec3 p, float t) { // line ${i}`
        : `    p = sin(p * ${(i % 13) + 1}.0 + vec3(t, ${i}.0, 0.5)) * 0.5 + cos(p.yzx);`,
    );
  return out.join('\n');
}

function startLoad(kind: Sv01Load): void {
  const host = el(
    document,
    'div',
    // token-exempt: spike measurement geometry (load area beside the scene canvas), not a look
    'position:absolute;left:660px;top:0;width:600px;height:780px;overflow:hidden',
  );
  document.body.appendChild(host);
  if (kind === 'typing') {
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: glslDoc(3000),
        extensions: [
          lineNumbers(),
          highlightActiveLine(),
          drawSelection(),
          history(),
          StreamLanguage.define(cLike),
          syntaxHighlighting(defaultHighlightStyle),
        ],
      }),
    });
    view.dispatch({ selection: { anchor: view.state.doc.line(40).from } });
    const text = 'vec3 col = mix(a, b, smoothstep(0.0, 1.0, t)); ';
    let i = 0;
    // bursts: 30 chars/s for 1.5 s, then 0.5 s pause (a fast typist, keystroke by keystroke)
    const timer = setInterval(() => {
      if (i++ % 60 >= 45) return;
      key();
    }, 33);
    const key = timed(() => {
      const ch = text[i % text.length]!;
      const pos = view.state.selection.main.head;
      view.dispatch({
        changes: { from: pos, insert: ch },
        selection: { anchor: pos + 1 },
        userEvent: 'input.type',
        scrollIntoView: true,
      });
      // the editor reads layout after a keystroke (cursor coords, lint underline positions)
      view.coordsAtPos(view.state.selection.main.head);
    });
    loadStops.push(() => {
      clearInterval(timer);
      view.destroy();
      host.remove();
    });
  } else if (kind === 'react') {
    const root: Root = createRoot(host);
    const N = 3000;
    const render = (tick: number) =>
      createElement(
        'div',
        null,
        Array.from({ length: N }, (_, i) =>
          createElement('div', { key: i, style: { height: 2, fontSize: 2 } }, `${i}:${tick}`),
        ),
      );
    let tick = 0;
    // bursts: a re-render of 3000 rows every 16 ms for 1 s, then 0.5 s pause
    const timer = setInterval(() => {
      tick++;
      if (tick % 90 >= 60) return;
      commit();
    }, 16);
    const commit = timed(() => {
      flushSync(() => root.render(render(tick)));
      void host.offsetHeight; // layout, as a real panel update would
    });
    loadStops.push(() => {
      clearInterval(timer);
      root.unmount();
      host.remove();
    });
  } else {
    const timer = setInterval(
      timed(() => {
        const end = performance.now() + 50;
        while (performance.now() < end) {
          /* a 50 ms long task */
        }
      }),
      100,
    );
    loadStops.push(() => {
      clearInterval(timer);
      host.remove();
    });
  }
}

/** Busy-wait inside a reload-able page is not needed: main reloads / crashes the editor. */
function startEditor(): void {
  document.body.style.cssText = 'margin:0;background:black;overflow:hidden';
  const api = {
    setup,
    measure,
    info,
    reopenOutput,
    teardown: () => teardown(true),
    load: (kind: Sv01Load) => startLoad(kind),
    stopLoads,
    setCfg: (c: Partial<Sv01Cfg>) => {
      if (S.mode === 'A') S.loop?.setCfg(c);
      else if (S.mode === 'B') S.worker?.postMessage({ type: 'cfg', cfg: c });
      else S.remote?.send({ type: 'cfg', cfg: c });
    },
    hasChild: () => {
      const w = window.open('', CHILD_NAME, 'width=640,height=360');
      return { reused: !!w?.document.getElementById('sv01-out') };
    },
    firstFrameSinceNavMs: async () => {
      const st = await rawStats();
      return st?.firstFrameAbs ? st.firstFrameAbs - performance.timeOrigin : null;
    },
    received: () => S.received,
  };
  (window as unknown as { __sv01Spike: typeof api }).__sv01Spike = api;
  console.log('[SV01] editor ready');
}

// ---- today's output window (T) ----
function startOutput(): void {
  document.body.style.cssText = 'margin:0;background:black;overflow:hidden';
  let loop: Sv01Loop | null = null;
  let frames: MessagePort | null = null;
  let inFlight = 0;
  let dropped = 0;
  let oc: OffscreenCanvas | null = null;
  let gpu: Sv01Gpu | null = null;
  const onLink = (msg: MessagePort, fr: MessagePort) => {
    frames = fr;
    inFlight = 0;
    fr.onmessage = () => {
      inFlight = Math.max(0, inFlight - 1);
    };
    msg.onmessage = (e: MessageEvent) => {
      const d = e.data as { type: string; [k: string]: unknown };
      if (d.type === 'start') void start(d['cfg'] as Sv01Cfg & { out: number[]; scene: number[] });
      else if (d.type === 'input')
        loop?.input(d['x'] as number, d['y'] as number, d['t'] as number);
      else if (d.type === 'stats')
        msg.postMessage({ type: 'stats', id: d['id'], stats: loop?.stats() ?? null });
      else if (d.type === 'reset') loop?.reset();
      else if (d.type === 'cfg') loop?.setCfg(d['cfg'] as Partial<Sv01Cfg>);
      else if (d.type === 'stop') {
        loop?.stop();
        loop = null;
        gpu?.device.destroy();
        gpu = null;
      }
    };
  };
  const start = async (cfg: Sv01Cfg & { out: number[]; scene: number[] }) => {
    loop?.stop();
    gpu?.device.destroy();
    document.getElementById('sv01-out')?.remove();
    const canvas = el(document, 'canvas', 'width:100vw;height:100vh;display:block');
    canvas.id = 'sv01-out';
    canvas.width = cfg.out[0]!;
    canvas.height = cfg.out[1]!;
    document.body.appendChild(canvas);
    gpu = await createSv01Gpu(navigator.gpu, cfg.simN);
    oc = new OffscreenCanvas(cfg.scene[0]!, cfg.scene[1]!);
    const game = createSv01View(gpu, canvas.getContext('webgpu') as GPUCanvasContext, false);
    const scene = createSv01View(gpu, oc.getContext('webgpu') as GPUCanvasContext, true);
    loop = startSv01Loop({
      gpu,
      game,
      scene,
      raf: (cb) => requestAnimationFrame(cb),
      cancel: (id) => cancelAnimationFrame(id),
      cfg,
      rafOrigin: performance.timeOrigin,
      afterScene: ({ inputAbs }) => {
        if (!frames || !oc) return;
        if (inFlight >= 2) {
          dropped++;
          return;
        }
        const bitmap = oc.transferToImageBitmap();
        inFlight++;
        frames.postMessage({ bitmap, inputAbs }, [bitmap]);
      },
    });
  };
  window.addEventListener('message', (e: MessageEvent) => {
    const d = e.data as { type?: unknown } | null;
    if (e.source !== window || d?.type !== ENGINE_PORT_TAG) return;
    if (e.ports[0] && e.ports[1]) onLink(e.ports[0], e.ports[1]);
  });
  window.api?.engine?.requestPort();
  const api = {
    measure: async (ms: number) => {
      loop?.reset();
      await new Promise((r) => setTimeout(r, ms));
      const st = loop?.stats();
      if (!st) return null;
      const iv = intervalsOf(st.frames);
      return {
        n: iv.n,
        p50: iv.p50,
        p95: iv.p95,
        max: iv.max,
        over2: iv.over2,
        twoVsync: iv.twoVsync,
        dropped,
      };
    },
    running: () => !!loop,
  };
  (window as unknown as { __sv01Spike: typeof api }).__sv01Spike = api;
  console.log('[SV01] output ready');
}

export function startSv01Spike(role: 'output' | 'editor'): void {
  if (role === 'output') startOutput();
  else startEditor();
}
