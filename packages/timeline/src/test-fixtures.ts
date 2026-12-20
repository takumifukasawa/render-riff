/** A valid timeline using every track kind, curve kind, key mode and option (tests only). */
import type { TimelineAsset } from './types';

export function fullTimeline(): TimelineAsset {
  return {
    format: 'render-riff.timeline',
    version: 1,
    tickResolution: 24_000,
    displayRate: { num: 60, den: 1 },
    evaluation: 'subFrame',
    duration: 240_000,
    easings: {
      snap: {
        keys: [
          { x: 0, y: 0, interpolation: 'cubic', tangentMode: 'user', tangent: 0 },
          { x: 0.5, y: 1.1, interpolation: 'ease', ease: 'quadOut' },
          { x: 1, y: 1, interpolation: 'linear', tangentMode: 'break', inTangent: 0.5 },
        ],
      },
    },
    audio: { file: 'audio/track.wav', offset: -2400 },
    tracks: [
      {
        id: 'cam-move',
        kind: 'property',
        binding: 'Main Camera',
        clips: [
          {
            id: 'c1',
            start: 0,
            duration: 48_000,
            easeOut: { ticks: 4800, ease: 'custom:snap' },
            postExtrapolation: 'none',
            curves: [
              {
                property: 'transform.t',
                channel: 0,
                keys: [
                  { tick: 0, value: 0, interpolation: 'cubic' },
                  {
                    tick: 24_000,
                    value: 2,
                    interpolation: 'cubic',
                    tangentMode: 'user',
                    tangent: 1,
                  },
                  {
                    tick: 48_000,
                    value: 1,
                    interpolation: 'linear',
                    tangentMode: 'break',
                    inTangent: -1,
                    outTangent: 0,
                  },
                ],
              },
              {
                component: 'camera#0',
                property: 'live',
                keys: [{ tick: 0, value: { binding: 'Main Camera' }, interpolation: 'constant' }],
              },
              {
                component: 'light',
                property: 'color',
                channel: 2,
                keys: [
                  { tick: 0, value: 0.5, interpolation: 'ease', ease: 'sineInOut' },
                  { tick: 2400, value: 1, interpolation: 'constant' },
                ],
              },
            ],
          },
          {
            id: 'c2',
            start: 48_000,
            duration: 24_000,
            easeIn: { ticks: 2400 },
            preExtrapolation: 'none',
            curves: [
              {
                component: 'orbit',
                property: 'target.mode',
                keys: [
                  { tick: 0, value: 'a', interpolation: 'constant' },
                  { tick: 400, value: 'b', interpolation: 'constant' },
                ],
              },
            ],
          },
        ],
      },
      {
        id: 'bloom',
        kind: 'param',
        param: 'post.bloom.intensity',
        liveOverride: true,
        clips: [
          {
            id: 'p1',
            start: 0,
            duration: 240_000,
            curves: [
              {
                keys: [
                  { tick: 0, value: 0, interpolation: 'linear' },
                  { tick: 240_000, value: 4, interpolation: 'linear' },
                ],
              },
            ],
          },
        ],
      },
      {
        id: 'show-cube',
        kind: 'activation',
        binding: 'Cube',
        clips: [
          { id: 'a1', start: 0, duration: 400, preExtrapolation: 'none' },
          { id: 'a2', start: 400, duration: 400, postExtrapolation: 'none' },
        ],
      },
      {
        id: 'cues',
        kind: 'event',
        binding: 'Director',
        markers: [
          { id: 'm1', tick: 0, event: 'start' },
          { id: 'm2', tick: 24_000, event: 'flash', arg: { color: [1, 0, 0], strength: 2 } },
        ],
      },
    ],
  };
}
