/**
 * EDITOR window: the page's Scene view tab client (SC08), linked to every new frame port
 * (host/editor-boot.ts `onSceneFramePort`). Test builds also expose `window.__renderRiffSceneTab`
 * (stats + a pixel sample of the tab's canvas) for the e2e and the budget script.
 */
import { appendConsoleLog, getConsoleLog } from '../console/console-log';
import { onSceneFramePort } from '../host/editor-boot';
import { getEngineClient, latestEvent } from '../host/engine-client';
import { getEditorScene, onEditorSceneReady } from '../scene/scene-boot';
import { subscribeEditorScene } from '../scene/scene-store';
import { getGizmoSettingsStore, type GizmoTool } from './gizmo-settings';
import type { V2 } from './gizmo-math';
import { clientHandles, clientIcons, clientPoint, gizmoView, type ToolHandle } from './gizmo-view';
import type { HelperStyle } from './helper-gizmos';
import { getAppPilot } from './pilot-boot';
import {
  createSceneTabClient,
  linkSceneTabClient,
  statsSceneTabClient,
  subscribeFramesSceneTabClient,
  type SceneTabClient,
  type SceneTabClientStats,
} from './scene-tab-client';
import {
  createStage3ClosedNotice,
  monitorWaitsEntry,
  noteSceneOpsStage3ClosedNotice,
  noteStage3OpenStage3ClosedNotice,
} from './stage3-closed-notice';

const TEST_HOOKS =
  import.meta.env.VITE_RENDER_RIFF_TEST_HOOKS === '1' ||
  import.meta.env.VITE_RENDER_RIFF_SELFTEST === '1';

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
    /** C402: the gizmo is greyed / not draggable with this note (the Main Camera under Live). */
    locked: string | null;
    /** C403: the gizmo sits on the ghost of the target's authored pose (behaviour-driven). */
    ghost: boolean;
    /**
     * G401: rotate tool = the rings (`rx`, `ry`, `rz`, `rv`: a point on each drawn half). SV02g:
     * scale tool = `sx`, `sy`, `sz` (75 % along each visible shaft) and `su` (the centre cube).
     */
    handles: Partial<Record<ToolHandle, { x: number; y: number }>> | null;
    hover: ToolHandle | null;
    active: ToolHandle | null;
    space: 'world' | 'local';
    tool: GizmoTool;
  };
  /** G401: each drawn actor icon's centre in client CSS px, by entity id (the live icon). */
  icons(): Record<string, { x: number; y: number }>;
  /** C403: each ghost icon (an authored pose of a behaviour-driven actor), by entity id. */
  ghostIcons(): Record<string, { x: number; y: number }>;
  /**
   * G401: the helper lines drawn, counted by style (+ dashed ones). C403: `dashed` counts the
   * helpers' own dashes (far planes, inner cones, range hints), not the ghost frustums (all dashed:
   * counted as `ghost`).
   */
  helpers(): Record<HelperStyle | 'dashed', number>;
  /** G402: the drawn helper lines of one style (world endpoints), for the frustum corner checks. */
  helperLines(style: HelperStyle): {
    a: [number, number, number];
    b: [number, number, number];
    dashed: boolean;
  }[];
  /** G401: the piloted actor (null: not piloting). */
  pilot(): string | null;
  /**
   * RF02: how far behind the picture is. `frames` = each frame drawn (wall ms, the editor batch
   * seq it shows, null before any); `ops` = each batch sent to the output (wall ms, seq). A
   * batch's latency = the first frame with `docSeq >= seq` minus its send time. Last 600 of each.
   * RF03: `handle` = the move gizmo's origin in client CSS px as drawn with that frame (null: none).
   */
  latencyLog(): {
    frames: { at: number; docSeq: number | null; handle: { x: number; y: number } | null }[];
    ops: { at: number; seq: number }[];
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
    // R413: while the stage-3 view is closed the output opens the window with the view: say so
    if (!open && latestEvent('stage3.open')?.open === false)
      appendConsoleLog(getConsoleLog(), monitorWaitsEntry('scene'));
    getEngineClient().send({ type: 'monitor.setOpen', monitor: 'scene', open: !open });
  });
  // R413 (review 4b F1): a cube / light / SDF object added while the stage-3 view is closed does
  // not show on the output: one Console line per closed period says why
  const notice = createStage3ClosedNotice();
  getEngineClient().on('stage3.open', (e) => noteStage3OpenStage3ClosedNotice(notice, e.open));
  const watchScene = () => {
    const scene = getEditorScene();
    if (!scene) return;
    subscribeEditorScene(scene.store, (ch) => {
      if (ch.kind !== 'ops' || ch.layer !== 'scene') return;
      const entry = noteSceneOpsStage3ClosedNotice(notice, ch.ops);
      if (entry) appendConsoleLog(getConsoleLog(), entry);
    });
  };
  if (getEditorScene()) watchScene();
  else onEditorSceneReady(watchScene);
  if (TEST_HOOKS) {
    window.__renderRiffSceneTab = sceneTabTestHook(c);
    watchLatencyLog(c);
  }
}

const LATENCY_LOG_MAX = 600;
const latencyLog = {
  frames: [] as {
    at: number;
    docSeq: number | null;
    handle: { x: number; y: number } | null;
  }[],
  ops: [] as { at: number; seq: number }[],
};

/** Test builds: stamp every drawn frame and every batch sent (see `latencyLog`). */
function watchLatencyLog(c: SceneTabClient): void {
  const wall = () => performance.timeOrigin + performance.now();
  const keep = <T>(a: T[], v: T) => {
    a.push(v);
    if (a.length > LATENCY_LOG_MAX) a.splice(0, a.length - LATENCY_LOG_MAX);
  };
  subscribeFramesSceneTabClient(c, () => {
    const f = { at: wall(), docSeq: c.camera?.docSeq ?? null, handle: null as null | V2 };
    keep(latencyLog.frames, f);
    // the overlay redraws from this frame after this listener: read what it drew afterwards
    queueMicrotask(() => {
      f.handle = clientHandles(gizmoView)?.screen ?? null;
    });
  });
  const watch = () => {
    const scene = getEditorScene();
    if (!scene) return;
    // subscribed after the sync's own subscriber: `sync.seq` is already this batch's number
    subscribeEditorScene(scene.store, (ch) => {
      if (ch.kind === 'ops') keep(latencyLog.ops, { at: wall(), seq: scene.sync.seq });
    });
  };
  if (getEditorScene()) watch();
  else onEditorSceneReady(watch);
}

function sceneTabTestHook(c: SceneTabClient): SceneTabTestHook {
  return {
    stats: () => statsSceneTabClient(c),
    canvasSize: () => ({ width: c.canvas?.width ?? 0, height: c.canvas?.height ?? 0 }),
    gizmo: () => ({
      target: gizmoView.target,
      locked: gizmoView.locked,
      ghost: gizmoView.target !== null && gizmoView.ghosts.includes(gizmoView.target),
      handles: clientHandles(gizmoView),
      hover: gizmoView.hover,
      active: gizmoView.active,
      space: getGizmoSettingsStore().state.space,
      tool: getGizmoSettingsStore().state.tool,
    }),
    icons: () => clientIcons(gizmoView),
    ghostIcons: () => clientIcons(gizmoView, true),
    helpers: () => {
      const out = {
        light: 0,
        lightSelected: 0,
        camera: 0,
        cameraLive: 0,
        cameraMain: 0,
        ghost: 0,
        dashed: 0,
      };
      for (const l of gizmoView.helpers) {
        out[l.style]++;
        if (l.dashed && l.style !== 'ghost') out.dashed++;
      }
      return out;
    },
    helperLines: (style) =>
      gizmoView.helpers
        .filter((l) => l.style === style)
        .map((l) => ({ a: [...l.a], b: [...l.b], dashed: l.dashed === true })),
    latencyLog: () => ({ frames: latencyLog.frames.slice(), ops: latencyLog.ops.slice() }),
    pilot: () => getAppPilot().id,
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
