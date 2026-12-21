/**
 * Render resolution (decision 0011 #13): the size the graph renders at, independent of the
 * window. Presets 720p / 1080p / 4K (16:9) and `native` (= the canvas's own pixel size, so the
 * final blit is 1:1). Default 1080p. Changing the preset is an explicit action (protocol
 * `render.resolution`); a window resize only reconfigures the canvas, never the render targets
 * of a fixed preset. Each view multiplies the base size by its own scale (render-graph `View`).
 *
 * Pure data + functions (render-resolution.test.ts).
 */

export const RENDER_RESOLUTION_PRESETS = ['720p', '1080p', '4k', 'native'] as const;
export type RenderResolutionPreset = (typeof RENDER_RESOLUTION_PRESETS)[number];
export const DEFAULT_RENDER_RESOLUTION: RenderResolutionPreset = '1080p';

/**
 * T419a: dynamic resolution on / off, set with `param.set` (boolean, default off). Applies to the
 * Game view and the output window only; the Scene view always renders at scale 1.0. Saved in
 * last-good as a setting next to the render resolution (T419c).
 */
export const DYNAMIC_RESOLUTION_PARAM = 'render.dynamicResolution'; // = LAST_GOOD_DYNAMIC_RESOLUTION_ID

export interface Size {
  width: number;
  height: number;
}

const FIXED: Record<Exclude<RenderResolutionPreset, 'native'>, Size> = {
  '720p': { width: 1280, height: 720 },
  '1080p': { width: 1920, height: 1080 },
  '4k': { width: 3840, height: 2160 },
};

export function isRenderResolutionPreset(v: unknown): v is RenderResolutionPreset {
  return typeof v === 'string' && (RENDER_RESOLUTION_PRESETS as readonly string[]).includes(v);
}

/** Base render size of a view for `preset`; `canvas` (pixels) is used by `native` only. */
export function presetSize(preset: RenderResolutionPreset, canvas: Size): Size {
  if (preset === 'native')
    return { width: Math.max(1, canvas.width), height: Math.max(1, canvas.height) };
  return { ...FIXED[preset] };
}

/**
 * SC08: a base size of `target`'s aspect that fits in `box` (never larger than `target`): the
 * scene view tab renders at its own aspect (no letterbox), at most at the preset's size.
 */
export function fitResolution(target: Size, box: Size): Size {
  const w = Math.max(1, target.width);
  const h = Math.max(1, target.height);
  const k = Math.min(1, box.width / w, box.height / h);
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) };
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The largest rect of `src`'s aspect that fits in `dst`, centred, in whole pixels (letterbox /
 * pillarbox bars on the rest). Equal sizes give the full target (a 1:1 blit).
 */
export function letterbox(src: Size, dst: Size): Rect {
  if (src.width === dst.width && src.height === dst.height)
    return { x: 0, y: 0, width: dst.width, height: dst.height };
  const s = Math.min(dst.width / src.width, dst.height / src.height);
  const width = Math.max(1, Math.min(dst.width, Math.round(src.width * s)));
  const height = Math.max(1, Math.min(dst.height, Math.round(src.height * s)));
  return {
    x: Math.floor((dst.width - width) / 2),
    y: Math.floor((dst.height - height) / 2),
    width,
    height,
  };
}
