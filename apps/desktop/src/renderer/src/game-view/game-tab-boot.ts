/**
 * EDITOR window: the Game view tab's client (P404, PIE: decision 0015 Q106-Q109), the SC08 tab
 * client sending `gameTab.set`, linked to every new Game frame port (host/editor-boot.ts
 * `onGameFramePort`). Test builds expose `window.__renderRiffGameTab` (stats + a pixel sample).
 */
import { onGameFramePort } from '../host/editor-boot';
import { getEngineClient } from '../host/engine-client';
import {
  createSceneTabClient,
  linkSceneTabClient,
  statsSceneTabClient,
  type SceneTabClient,
  type SceneTabClientStats,
} from '../scene-view/scene-tab-client';

const TEST_HOOKS =
  import.meta.env.VITE_RENDER_RIFF_TEST_HOOKS === '1' ||
  import.meta.env.VITE_RENDER_RIFF_SELFTEST === '1';

export type GameTabTestHook = {
  stats(): SceneTabClientStats;
  /** Mean sRGB (0..255) of a `box` x `box` square at (u, v) in [0, 1] of the tab's canvas. */
  sample(u: number, v: number, box?: number): [number, number, number] | null;
  /** The whole canvas as RGBA bytes, scaled to `w` x `h` (null before a frame). */
  pixels(w: number, h: number): number[] | null;
};

declare global {
  interface Window {
    __renderRiffGameTab?: GameTabTestHook;
  }
}

let client: SceneTabClient | null = null;
/** GV01: the preview size last chosen (sent again on every new link). */
type PreviewRender = { width: number; height: number; exact: boolean } | null;
let preview: PreviewRender = null;
let previewSent = false;

const sendPreview = () =>
  getEngineClient().send({ type: 'gameTab.preview', render: preview ? { ...preview } : null });

/** GV01: what the output renders for the tab (null = the output's frame); sent on change. */
export function setGameTabPreview(render: PreviewRender): void {
  const same =
    previewSent &&
    (preview === render ||
      (preview !== null &&
        render !== null &&
        preview.width === render.width &&
        preview.height === render.height &&
        preview.exact === render.exact));
  if (same) return;
  preview = render ? { ...render } : null;
  previewSent = true;
  sendPreview();
}

export function getGameTabClient(): SceneTabClient {
  client ??= createSceneTabClient({
    send: (cmd) => getEngineClient().send(cmd),
    command: 'gameTab.set',
  });
  return client;
}

export function bootGameTab(): void {
  const c = getGameTabClient();
  onGameFramePort((port) => {
    linkSceneTabClient(c, port);
    if (port && previewSent) sendPreview();
  });
  if (TEST_HOOKS) window.__renderRiffGameTab = gameTabTestHook(c);
}

function readCanvas(c: SceneTabClient, w: number, h: number): Uint8ClampedArray | null {
  const src = c.canvas;
  if (!src || !c.receiver.stats.size || src.width < 1 || src.height < 1) return null;
  const oc = new OffscreenCanvas(w, h);
  const g = oc.getContext('2d', { willReadFrequently: true });
  if (!g) return null;
  g.drawImage(src, 0, 0, w, h);
  return g.getImageData(0, 0, w, h).data;
}

function gameTabTestHook(c: SceneTabClient): GameTabTestHook {
  return {
    stats: () => statsSceneTabClient(c),
    sample: (u, v, box = 9) => {
      const src = c.canvas;
      if (!src) return null;
      const d = readCanvas(c, src.width, src.height);
      if (!d) return null;
      const x0 = Math.min(src.width - box, Math.max(0, Math.round(u * src.width) - (box >> 1)));
      const y0 = Math.min(src.height - box, Math.max(0, Math.round(v * src.height) - (box >> 1)));
      const rgb: [number, number, number] = [0, 0, 0];
      let n = 0;
      for (let y = y0; y < y0 + box; y++)
        for (let x = x0; x < x0 + box; x++) {
          const i = (y * src.width + x) * 4;
          for (let k = 0; k < 3; k++) rgb[k]! += d[i + k]!;
          n++;
        }
      return [rgb[0] / n, rgb[1] / n, rgb[2] / n];
    },
    pixels: (w, h) => {
      const d = readCanvas(c, w, h);
      return d ? Array.from(d) : null;
    },
  };
}
