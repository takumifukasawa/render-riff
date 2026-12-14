/** Test fixtures for the Curves view model and gestures (not exported to the app). */
import { createTimelineAsset, type TimelineAsset, type TimelineKey } from '@render-riff/timeline';
import type { KeyRef } from './gesture-refs';

/** The time models the Curves tests run under: [tickResolution, fps]. */
export const TIME_MODELS: readonly (readonly [number, number])[] = [
  [24_000, 60],
  [48_000, 30],
  [1_000, 25],
];

export const cubic = (
  tick: number,
  value: number,
  extra: Partial<TimelineKey> = {},
): TimelineKey => ({
  tick,
  value,
  interpolation: 'cubic',
  ...extra,
});

/**
 * `mv` (property, binding Cam): clip c1 at frame 10, 100 frames, x = cubic 0 / 10 / 0 at frames
 * 0 / 20 / 60, y = cubic 5 at frames 0 and 40, a string curve `text/content`; clip c2 at frame
 * 120, 40 frames, x = 3 at frame 0. `p1` (param): clip pc at 0, 50 frames, linear 0 -> 1.
 */
export function curvesAsset(tickResolution = 24_000, fps = 60): TimelineAsset {
  const f = tickResolution / fps;
  const a = createTimelineAsset(200 * f);
  a.tickResolution = tickResolution;
  a.displayRate = { num: fps, den: 1 };
  a.tracks = [
    {
      id: 'mv',
      kind: 'property',
      binding: 'Cam',
      clips: [
        {
          id: 'c1',
          start: 10 * f,
          duration: 100 * f,
          curves: [
            {
              property: 'transform.t',
              channel: 0,
              keys: [cubic(0, 0), cubic(20 * f, 10), cubic(60 * f, 0)],
            },
            { property: 'transform.t', channel: 1, keys: [cubic(0, 5), cubic(40 * f, 5)] },
            {
              component: 'text',
              property: 'content',
              keys: [{ tick: 0, value: 'a', interpolation: 'constant' }],
            },
          ],
        },
        {
          id: 'c2',
          start: 120 * f,
          duration: 40 * f,
          curves: [{ property: 'transform.t', channel: 0, keys: [cubic(0, 3)] }],
        },
      ],
    },
    {
      id: 'p1',
      kind: 'param',
      param: 'post.bloom',
      clips: [
        {
          id: 'pc',
          start: 0,
          duration: 50 * f,
          curves: [
            {
              keys: [
                { tick: 0, value: 0, interpolation: 'linear' },
                { tick: 50 * f, value: 1, interpolation: 'linear' },
              ],
            },
          ],
        },
      ],
    },
  ];
  return a;
}

/** A key of clip c1's x curve at relative frame `frame`. */
export const x1 = (frame: number, tpf: number): KeyRef => ({
  trackId: 'mv',
  clipId: 'c1',
  curve: 'transform.t:0',
  tick: frame * tpf,
});
export const y1 = (frame: number, tpf: number): KeyRef => ({
  trackId: 'mv',
  clipId: 'c1',
  curve: 'transform.t:1',
  tick: frame * tpf,
});
