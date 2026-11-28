/**
 * EDITOR window: the page's Scene view tab client (SC08), linked to every new frame port
 * (host/editor-boot.ts `onSceneFramePort`). Test builds also expose `window.__renderRiffSceneTab`
 * (stats + a pixel sample of the tab's canvas) for the e2e and the budget script.
 */
import { onSceneFramePort } from '../host/editor-boot';
import { getEngineClient, latestEvent } from '../host/engine-client';
import type { Handle } from './gizmo-math';
import { getGizmoSettingsStore } from './gizmo-settings';
import { clientHandles, clientPoint, gizmoView } from './gizmo-view';
import {
  createSceneTabClient,
  linkSceneTabClient,
  statsSceneTabClient,
  type SceneTabClient,
  type SceneTabClientStats,
} from './scene-tab-client';

const TEST_HOOKS =
  import.meta.env['VITE_RENDER_RIFF_TEST_HOOKS'] === '1' ||
  import.meta.env['VITE_RENDER_RIFF_SELFTEST'] === '1';

/** EDITOR test hook (test builds only). */
export type SceneTabTestHook = {
  stats(): SceneTabClientStats;
  /** The tab canvas' pixel size (= the last bitmap's size; 0 x 0 without a canvas). */
  canvasSize(): { width: number; height: number };
  /**
   * Mean sRGB (0..255) of a `box` x `box` square of the tab's canvas centred at (u, v) in [0, 1]
   * (null without a canvas or a frame); `lit` = fraction of the whole canvas brighter than ~10 %.
   */
  sample(u: number, v: number, box?: number): { rgb: [number, number, number]; lit: number } | null;
  /**
   * SC04: the move gizmo as last drawn: the entity it is on, each visible handle's point in
   * client CSS px (an axis 75 % along its shaft, a plane square's centre: where a real mouse
   * grabs it), hover / active handle, the axes space; null fields before a frame.
   */
  gizmo(): {
    target: string | null;
    handles: Partial<Record<Handle, { x: number; y: number }>> | null;
    hover: Handle | null;
    active: Handle | null;
    space: 'world' | 'local';
  };
  /** SC04: a world point in client CSS px through the shown frame's camera (null: off / none). */
  clientPoint(world: [number, number, number]): { x: number; y: number } | null;
};

declare global {
  interface Window {
    __renderRiffSceneTab?: SceneTabTestHook;
  }
}

let client: SceneTabClient | null = null;

/** The page's client (created by `bootSceneTab`; a detached one before that, e.g. in tests). */
export function getSceneTabClient(): SceneTabClient {
  client ??= createSceneTabClient({ send: (cmd) => getEngineClient().send(cmd) });
  return client;
}

export function bootSceneTab(): void {
  const c = getSceneTabClient();
  onSceneFramePort((port) => linkSceneTabClient(c, port));
  // Window > Scene Monitor Window: the separate monitor window (flip the engine side's state)
  window.api?.menu?.onSceneMonitorToggle?.(() => {
    const open = latestEvent('monitor.state')?.open.scene ?? false;
    getEngineClient().send({ type: 'monitor.setOpen', monitor: 'scene', open: !open });
  });
  if (TEST_HOOKS) window.__renderRiffSceneTab = sceneTabTestHook(c);
}

function sceneTabTestHook(c: SceneTabClient): SceneTabTestHook {
  return {
    stats: () => statsSceneTabClient(c),
    canvasSize: () => ({ width: c.canvas?.width ?? 0, height: c.canvas?.height ?? 0 }),
    gizmo: () => ({
      target: gizmoView.target,
      handles: clientHandles(gizmoView),
      hover: gizmoView.hover,
      active: gizmoView.active,
      space: getGizmoSettingsStore().state.space,
    }),
    clientPoint: (w) => clientPoint(gizmoView, w),
    sample: (u, v, box = 9) => {
      const src = c.canvas;
      if (!src || !c.receiver.stats.size || src.width < 1 || src.height < 1) return null;
      const w = src.width;
      const h = src.height;
      const oc = new OffscreenCanvas(w, h);
      const g = oc.getContext('2d', { willReadFrequently: true });
      if (!g) return null;
      g.drawImage(src, 0, 0);
      const x = Math.min(w - box, Math.max(0, Math.round(u * w) - (box >> 1)));
      const y = Math.min(h - box, Math.max(0, Math.round(v * h) - (box >> 1)));
      const d = g.getImageData(x, y, Math.min(box, w), Math.min(box, h)).data;
      const rgb: [number, number, number] = [0, 0, 0];
      for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) rgb[k]! += d[i + k]!;
      const n = d.length / 4;
      const all = g.getImageData(0, 0, w, h).data;
      let lit = 0;
      for (let i = 0; i < all.length; i += 4) if (all[i]! + all[i + 1]! + all[i + 2]! > 75) lit++;
      return { rgb: [rgb[0] / n, rgb[1] / n, rgb[2] / n], lit: lit / (all.length / 4) };
    },
  };
}
