/** Test fixtures for the timeline view model (not exported to the app). */
import type { Scene } from '@render-riff/scene';
import { createTimelineAsset, type TimelineAsset, type TimelineKey } from '@render-riff/timeline';

export const ent = (id: string, name: string, types: string[] = []): Scene['entities'][number] =>
  ({
    id,
    name,
    parent: null,
    transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
    components: types.map((type, i) => ({ id: `c${i}`, type, data: {} })),
  }) as unknown as Scene['entities'][number];

export const sceneOf = (...entities: Scene['entities']): Scene =>
  ({ version: 1, entities }) as unknown as Scene;

const k = (tick: number, value: number): TimelineKey => ({
  tick,
  value,
  interpolation: 'linear',
});

/** Cam: transform.t x/y + a light prop + activation + events; one param track. */
export function sampleAsset(): TimelineAsset {
  const a = createTimelineAsset(240_000);
  a.tracks = [
    {
      id: 'camMove',
      kind: 'property',
      binding: 'Cam',
      clips: [
        {
          id: 'c1',
          start: 4000,
          duration: 8000,
          easeIn: { ticks: 800 },
          easeOut: { ticks: 400 },
          curves: [
            { property: 'transform.t', channel: 0, keys: [k(0, 0), k(4000, 1), k(8000, 2)] },
            { property: 'transform.t', channel: 1, keys: [k(2000, 5)] },
            { component: 'light', property: 'intensity', keys: [k(0, 1)] },
          ],
        },
        {
          id: 'c2',
          start: 20000,
          duration: 4000,
          curves: [{ property: 'transform.t', channel: 0, keys: [k(0, 3)] }],
        },
      ],
    },
    {
      id: 'act',
      kind: 'activation',
      binding: 'Cam',
      clips: [{ id: 'a1', start: 0, duration: 16000 }],
    },
    {
      id: 'ev',
      kind: 'event',
      binding: 'Cam',
      markers: [{ id: 'm1', tick: 6000, event: 'go' }],
    },
    {
      id: 'p1',
      kind: 'param',
      param: 'post.bloom',
      clips: [{ id: 'pc', start: 0, duration: 8000, curves: [{ keys: [k(0, 0), k(8000, 1)] }] }],
    },
  ];
  return a;
}
