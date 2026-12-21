/** Test fixtures for the easing editor model (not exported to the app). */
import {
  applyTimelineOps,
  createEasingOps,
  createTimelineAsset,
  type EasingKey,
  type TimelineAsset,
} from '@render-riff/timeline';
import type { EasingView } from './easing-view';

export const EASING_NAME = 'snap';

/** An easing with the given keys on an empty timeline. */
export function easingAsset(keys?: readonly EasingKey[]): TimelineAsset {
  const base = createTimelineAsset(48000);
  const r = createEasingOps(base, { name: EASING_NAME, ...(keys ? { keys } : {}) });
  if (!r.ok) throw new Error(r.message);
  const a = applyTimelineOps(base, r.ops);
  if (!a.ok) throw new Error('fixture invalid');
  return a.timeline;
}

/** 100 px per x unit, y 0..1 over 100 px with a margin: y -0.5..1.5 over 200 px. */
export const view: EasingView = {
  left: 10,
  top: 10,
  width: 100,
  height: 200,
  yMin: -0.5,
  yMax: 1.5,
};

export const cubicKey = (x: number, y: number, extra: Partial<EasingKey> = {}): EasingKey => ({
  x,
  y,
  interpolation: 'cubic',
  ...extra,
});
