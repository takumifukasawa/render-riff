/**
 * Background pass parameters. The numeric ones are declared as lanes (name, range, default) so a
 * later MIDI / lane binding can drive them by key without knowing the pass; `debug` is a toggle.
 * Packed into a 32-byte uniform (BG_PARAMS_WGSL, background/shaders.ts).
 */

export type BackgroundDebug = 'off' | 'depth' | 'occlusion' | 'points';

/** Cycle order of the debug key (B). `points` shows the T302 depth test pattern in phone view. */
export const BACKGROUND_DEBUG_MODES: readonly BackgroundDebug[] = [
  'off',
  'depth',
  'occlusion',
  'points',
];

export interface BackgroundParams {
  /** Opacity of person-mask pixels, 0..1. */
  frontFill: number;
  /** Opacity of the rest of the real image, 0..1. */
  backFill: number;
  /** ARConfidenceLevel below which depth counts as missing (0 accept all, 1 medium, 2 high). */
  minConfidence: number;
  /** firstPersonWeight below which the background writes FAR depth (see depth.ts). */
  depthMinWeight: number;
  debug: BackgroundDebug;
}

export type BackgroundLaneKey = 'frontFill' | 'backFill' | 'minConfidence' | 'depthMinWeight';

export interface LaneParam {
  key: BackgroundLaneKey;
  label: string;
  min: number;
  max: number;
  default: number;
  /** Integer-valued (MIDI 0..1 maps onto min..max then rounds). */
  step?: number;
}

export const BACKGROUND_LANES: readonly LaneParam[] = [
  { key: 'frontFill', label: 'person opacity', min: 0, max: 1, default: 1 },
  { key: 'backFill', label: 'background opacity', min: 0, max: 1, default: 1 },
  { key: 'minConfidence', label: 'min depth confidence', min: 0, max: 2, default: 1, step: 1 },
  { key: 'depthMinWeight', label: 'depth write min 1st-person', min: 0, max: 1, default: 0.999 },
];

export function defaultBackgroundParams(): BackgroundParams {
  const p = { debug: 'off' } as BackgroundParams;
  for (const l of BACKGROUND_LANES) p[l.key] = l.default;
  return p;
}

/** Sets a lane from a normalised 0..1 control value (e.g. a MIDI slot). */
export function setLaneNormalized(p: BackgroundParams, key: BackgroundLaneKey, v01: number): void {
  const l = BACKGROUND_LANES.find((x) => x.key === key);
  if (!l) return;
  const t = Math.min(1, Math.max(0, Number.isFinite(v01) ? v01 : 0));
  let v = l.min + (l.max - l.min) * t;
  if (l.step) v = Math.round(v / l.step) * l.step;
  p[key] = v;
}

export const BG_PARAMS_BYTES = 32;

/** [frontFill, backFill, minConfidence, depthMinWeight, debug, seed, 0, 0] */
export function packBackgroundParams(
  p: BackgroundParams,
  seed = 0,
  out = new ArrayBuffer(BG_PARAMS_BYTES),
): ArrayBuffer {
  const f = new Float32Array(out, 0, 4);
  f.set([p.frontFill, p.backFill, p.minConfidence, p.depthMinWeight]);
  new Uint32Array(out, 16, 4).set([BACKGROUND_DEBUG_MODES.indexOf(p.debug), seed >>> 0, 0, 0]);
  return out;
}

export function nextDebugMode(d: BackgroundDebug): BackgroundDebug {
  const i = BACKGROUND_DEBUG_MODES.indexOf(d);
  return BACKGROUND_DEBUG_MODES[(i + 1) % BACKGROUND_DEBUG_MODES.length]!;
}
