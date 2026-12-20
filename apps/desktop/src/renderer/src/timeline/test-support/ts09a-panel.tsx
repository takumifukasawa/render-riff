// TS09a: a jsdom harness for the Timeline panel over a real `TimelineDocs` store (the same store
// the editor window's panel edits; the main process and the file on disk are not involved). Used by
// the tests moved out of `e2e/timeline-add-track.spec.ts`.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { vi } from 'vitest';
import { createSceneRegistry, type Entity, type Scene } from '@render-riff/scene';
import type { TimelineAsset } from '@render-riff/timeline';
import { applyTimelineSnapshot, createTimelineDocs, timelineDoc, type TimelineDocs } from '../docs';
import { docsEditTarget } from '../edit-target';
import { TimelineView, type TimelineViewProps } from '../TimelinePanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

export const TS09A_NAME = 'at5';

export type Ts09aPanel = {
  docs: TimelineDocs;
  /** Renders the panel with the store's current document (the panel does it via `useTimelineDoc`). */
  render: () => void;
  /** Unmounts the panel (the dock tab closed); `render` mounts it again on the same store. */
  unmount: () => void;
  asset: () => TimelineAsset;
  /** `binding / kind` per track, a clipless property track as `Cube (empty)` (as the e2e `shape`). */
  shape: () => string[];
  dispose: () => void;
};

/** The row height the stylesheet token gives (jsdom applies no stylesheet). */
export const TS09A_ROW_H = 24;
/** The lanes' size (jsdom has no layout): tall enough for every row of these tests. */
const LANES = { w: 800, h: 400 };

/**
 * A layout for the lanes: the row height token, the canvas size and resize observers that are
 * fired after each render (the empty-row lane hints draw only for rows inside the lanes' height).
 */
function stubLayout(): { fire: () => void; restore: () => void } {
  const prevRO = globalThis.ResizeObserver;
  const observers = new Set<() => void>();
  globalThis.ResizeObserver = class {
    cb: () => void;
    constructor(cb: () => void) {
      this.cb = cb;
    }
    observe() {
      observers.add(this.cb);
    }
    unobserve() {}
    disconnect() {
      observers.delete(this.cb);
    }
  } as unknown as typeof ResizeObserver;
  const real = window.getComputedStyle.bind(window);
  const style = vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
    const cs = real(el, pseudo);
    return new Proxy(cs, {
      get: (t, k) => {
        if (k === 'getPropertyValue')
          return (n: string) =>
            n === '--vj-size-timeline-row' ? `${TS09A_ROW_H}px` : t.getPropertyValue(n);
        const v = Reflect.get(t, k) as unknown;
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
      },
    });
  });
  const rect = vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width: LANES.w,
    height: LANES.h,
    left: 0,
    top: 0,
    right: LANES.w,
    bottom: LANES.h,
    x: 0,
    y: 0,
  } as DOMRect);
  return {
    fire: () => act(() => [...observers].forEach((cb) => cb())),
    restore: () => {
      style.mockRestore();
      rect.mockRestore();
      globalThis.ResizeObserver = prevRO;
    },
  };
}

/** Mounts the panel for `asset` over `entities`; nothing is selected in the Hierarchy. */
export function mountTs09aPanel(asset: TimelineAsset, entities: Entity[]): Ts09aPanel {
  const layout = stubLayout();
  HTMLCanvasElement.prototype.getContext = (() => null) as never;
  Element.prototype.setPointerCapture ??= () => {};
  const docs = createTimelineDocs({
    save: () => new Promise(() => {}),
    log: () => {},
    setTimer: () => 0,
    clearTimer: () => {},
  });
  applyTimelineSnapshot(docs, {
    seq: 1,
    timelines: [{ name: TS09A_NAME, status: 'ok', timeline: asset, rev: 1 }],
  });
  const scene = { version: 7, entities } as unknown as Scene;
  const registry = createSceneRegistry();
  const target = docsEditTarget(docs, TS09A_NAME);
  const host = document.createElement('div');
  document.body.append(host);
  let root: Root | null = null;
  const current = () => timelineDoc(docs, TS09A_NAME)!;
  const props = (): TimelineViewProps => {
    const a = current();
    return {
      name: TS09A_NAME,
      asset: a,
      scene,
      director: null,
      dirView: {
        previewing: false,
        at: 0,
        director: {
          entity: 'd',
          component: 'c',
          timeline: TS09A_NAME,
          tick: 0,
          playing: false,
          wrap: 'hold',
          duration: a.duration,
          tickResolution: a.tickResolution,
        },
      } as TimelineViewProps['dirView'],
      edit: {
        target,
        banner: null,
        onReload: () => {},
        params: [],
        declaredIds: null,
        refreshParams: () => {},
        entity: null,
        registry,
      },
    };
  };
  const render = () => {
    root ??= createRoot(host);
    act(() => root!.render(<TimelineView {...props()} />));
    layout.fire();
  };
  const unmount = () => {
    if (!root) return;
    const r = root;
    root = null;
    act(() => r.unmount());
  };
  const shape = () =>
    current().tracks.map((t) =>
      t.kind === 'param'
        ? `param ${t.param}`
        : t.kind === 'property'
          ? `${t.binding}${t.clips.length === 0 ? ' (empty)' : ` [${[...new Set(t.clips.flatMap((c) => c.curves.map((cv) => cv.property)))].join(',')}]`}`
          : t.kind,
    );
  return {
    docs,
    render,
    unmount,
    asset: current,
    shape,
    dispose: () => {
      unmount();
      layout.restore();
      host.remove();
      document.body.innerHTML = '';
    },
  };
}

const q = (sel: string): HTMLElement | null => document.querySelector(sel);
/** The element with this test id (throws when absent). */
export const tid = (id: string): HTMLElement => {
  const el = q(`[data-testid="${id}"]`);
  if (!el) throw new Error(`no [data-testid="${id}"]`);
  return el;
};
export const has = (id: string): boolean => q(`[data-testid="${id}"]`) !== null;
export const press = (el: Element, key: string) =>
  act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));
export const click = (el: HTMLElement) => act(() => el.click());
export const typeInto = (el: HTMLInputElement, text: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
