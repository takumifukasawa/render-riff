// TS09b: the Timeline panel in jsdom with the e2e fixture of timeline-curves.spec (a Cube with
// cubic Position keys at frames 0 / 60 / 120) and the real timeline edit commands registered in
// the window registry, so a menu item and `commands.run` act on the same document.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createSceneRegistry, type Entity, type Scene } from '@render-riff/scene';
import {
  createTimelineAsset,
  type TimelineAsset,
  type TimelineKey,
  type TimelineTrack,
} from '@render-riff/timeline';
import { runCommandFromApi } from '../../api/commands-api';
import { registerCommands } from '../../commands/registry';
import { getWindowCommands } from '../../commands/window-commands';
import { createEditorScene } from '../../scene/scene-store';
import { timelineEditCommands } from '../commands';
import { getTimelinePanel } from '../commands-panel';
import type { CurvesScale } from '../curve-view';
import { applyTimelineSnapshot, createTimelineDocs, timelineDoc, type TimelineDocs } from '../docs';
import { TimelineView } from '../TimelinePanel';
import { useTimelineDoc } from '../use-timeline-doc';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

export const TPF = 400; // ticks per display frame (24000 ticks/s at 60 fps)
export const TRACK = 'cube-pos';
export const CLIP = 'c1';
export const NAME = 'ce7';
export const ROW_X = 'timeline-row-binding:Cube/prop:transform.t/ch:0';
export const ROW_POS = 'timeline-row-binding:Cube/prop:transform.t';

const key = (frame: number, value: number): TimelineKey => ({
  tick: frame * TPF,
  value,
  interpolation: 'cubic',
});

/** The e2e `smallAsset`: x -1 / 0.5 / -1, y 0 / 1 / 0, z 0 / -0.5 / 0 at frames 0 / 60 / 120. */
export function smallAsset(): TimelineAsset {
  const asset = createTimelineAsset(240 * TPF);
  asset.tracks = [
    {
      id: TRACK,
      kind: 'property',
      binding: 'Cube',
      clips: [
        {
          id: CLIP,
          start: 0,
          duration: asset.duration,
          curves: [
            { property: 'transform.t', channel: 0, keys: [key(0, -1), key(60, 0.5), key(120, -1)] },
            { property: 'transform.t', channel: 1, keys: [key(0, 0), key(60, 1), key(120, 0)] },
            { property: 'transform.t', channel: 2, keys: [key(0, 0), key(60, -0.5), key(120, 0)] },
          ],
        },
      ],
    } as TimelineTrack,
  ];
  return asset;
}

const cube = {
  id: 'tbk7-cube',
  name: 'Cube',
  parent: null,
  transform: { t: [0.5, 0, 0], r: [0, 0, 0], s: [1, 1, 1] },
  components: [],
} as unknown as Entity;
const scene = { version: 8, entities: [cube] } as unknown as Scene;
const registry = createSceneRegistry();

type Clip = { id: string; start: number; curves: { keys: TimelineKey[] }[] };
export const clipOf = (a: TimelineAsset): Clip =>
  (a.tracks[0] as unknown as { clips: Clip[] }).clips.find((c) => c.id === CLIP)!;
export const keysOf = (a: TimelineAsset, curve: number): TimelineKey[] =>
  clipOf(a).curves[curve]!.keys;

function Panel({ docs }: { docs: TimelineDocs }) {
  const v = useTimelineDoc(NAME, docs);
  if (!v) return null;
  return (
    <TimelineView
      name={NAME}
      asset={v.asset}
      scene={scene}
      director={null}
      dirView={null}
      edit={{
        target: v.target,
        banner: null,
        onReload: () => {},
        params: [],
        declaredIds: null,
        refreshParams: () => {},
        entity: cube,
        registry,
      }}
    />
  );
}

export type CurvesPanel = {
  docs: TimelineDocs;
  /** The document as `timeline.get` gives it. */
  asset: () => TimelineAsset;
  /** `commands.run` from the API (the window registry, the real timeline commands). */
  run: (id: string, args?: unknown) => Promise<unknown>;
  tid: (id: string) => HTMLElement;
  has: (id: string) => boolean;
  runFrames: () => void;
  scale: () => CurvesScale;
  /** Client coordinates of (tick, value) on the curves canvas (its rect is at 0, 0). */
  px: (tick: number, value: number) => { x: number; y: number };
  mouse: (type: string, x: number, y: number, init?: MouseEventInit) => MouseEvent;
  setMode: (mode: 'dope' | 'curves') => void;
  mode: () => string | undefined;
  unmount: () => void;
};

/**
 * Mount the panel on the e2e fixture. Stubs what jsdom lacks (layout of the curves canvas: an
 * 800 x 300 rect at 0, 0; no 2D context; rAF queued and run by `runFrames`).
 */
export function mountCurvesPanel(asset: TimelineAsset = smallAsset()): CurvesPanel {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    disconnect() {}
  };
  HTMLCanvasElement.prototype.getContext = (() => null) as never;
  HTMLCanvasElement.prototype.getBoundingClientRect = () =>
    ({ width: 800, height: 300, left: 0, top: 0, right: 800, bottom: 300, x: 0, y: 0 }) as DOMRect;
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.releasePointerCapture ??= () => {};
  let frames: FrameRequestCallback[] = [];
  globalThis.requestAnimationFrame = (cb) => frames.push(cb);
  globalThis.cancelAnimationFrame = () => {};

  const docs = createTimelineDocs({
    save: () => new Promise(() => {}),
    log: () => {},
    setTimer: () => 0,
    clearTimer: () => {},
  });
  applyTimelineSnapshot(docs, {
    seq: 1,
    timelines: [{ name: NAME, status: 'ok', timeline: asset, rev: 1 }],
  });
  const store = createEditorScene('main', scene);
  let seq = 1;
  const reg = getWindowCommands();
  const off = registerCommands(
    reg,
    timelineEditCommands({
      docs: () => docs,
      transport: () => ({}) as never,
      panel: getTimelinePanel,
      focused: () => true,
      keys: { recorder: () => null, store: () => store, seq: () => ++seq },
    }),
  );

  const host = document.createElement('div');
  document.body.append(host);
  const root: Root = createRoot(host);
  const runFrames = () =>
    act(() => {
      const f = frames;
      frames = [];
      for (const cb of f) cb(0);
    });
  act(() => root.render(<Panel docs={docs} />));
  runFrames();

  const tid = (id: string) => {
    const el = document.querySelector(`[data-testid="${id}"]`);
    if (!el) throw new Error(`no ${id}`);
    return el as HTMLElement;
  };
  const has = (id: string) => document.querySelector(`[data-testid="${id}"]`) !== null;
  const scale = (): CurvesScale => {
    const c = tid('timeline-curves');
    return {
      originTick: Number(c.dataset.originTick),
      pxPerTick: Number(c.dataset.pxPerTick),
      valueTop: Number(c.dataset.valueTop),
      pxPerValue: Number(c.dataset.pxPerValue),
    };
  };
  const px = (tick: number, value: number) => {
    const s = scale();
    return { x: (tick - s.originTick) * s.pxPerTick, y: (s.valueTop - value) * s.pxPerValue };
  };
  const mouse = (type: string, x: number, y: number, init: MouseEventInit = {}) => {
    const Ctor = type === 'wheel' ? WheelEvent : MouseEvent;
    const e = new Ctor(type, {
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: y,
      button: 0,
      ...init,
    });
    Object.defineProperty(e, 'pointerId', { value: 1 });
    act(() => void tid('timeline-curves').dispatchEvent(e));
    return e;
  };
  const lanes = () => tid('timeline-lanes');
  const setMode = (mode: 'dope' | 'curves') => {
    act(() => (document.querySelector(`[data-mode="${mode}"]`) as HTMLElement).click());
    runFrames();
  };
  return {
    docs,
    asset: () => timelineDoc(docs, NAME)!,
    run: (id, args) => runCommandFromApi(reg, { id, args }),
    tid,
    has,
    runFrames,
    scale,
    px,
    mouse,
    setMode,
    mode: () => lanes().dataset.mode,
    unmount: () => {
      act(() => root.unmount());
      host.remove();
      off();
      document.body.innerHTML = '';
    },
  };
}
