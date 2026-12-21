/**
 * Trails (T306), LiMixer initial values (decision 0008): heads cap 1024, spawn rate
 * 200000/s x Throttle^2 from random depth samples (human only), head life ~1.4 s, drag 6,
 * turbulence frequency 1.5 / amplitude 0.1, 60 GPU events per second per head; strips 512 x 32
 * points, 0.15 s per point, width 0.025 -> 0.01 with curves, additive blend (depth-tested, no
 * depth write).
 *
 * Heads are an ordinary particle pool that draws nothing: each head owns a strip (AllocStrip, no
 * strip left = the head is rejected, so at most `stripCount` heads are alive), emits events
 * (EmitTrailEvents) and the strips consume them the next frame (trails.ts). Head life is spread
 * 1.2 .. 1.6 s (mean 1.4) so the heads do not all die in the same frame.
 */
import { LANE_EFFECT_DEFAULTS, TRAILS_UPDATE } from '@render-riff/features';
import type { EffectDef } from '../schema';

export const TRAILS: EffectDef = {
  schema: 'render-riff.vfx-effect',
  version: 2,
  id: 'trails',
  name: LANE_EFFECT_DEFAULTS.trails.name,
  capacity: 1024,
  emitter: [{ id: 'spawnRate', module: 'SpawnRate', params: { trigger: 'rate', rate: 200_000 } }],
  initialize: [
    {
      id: 'spawn',
      module: 'PositionFromDepth',
      params: {
        sampling: 'random',
        minConfidence: 1,
        includeHuman: true,
        includeNonHuman: false,
      },
    },
    { id: 'life', module: 'SetLifetime', params: { min: 1.2, max: 1.6 } },
    { id: 'color', module: 'SetColorFromCapture', params: { gain: 1, alpha: 1 } },
    { id: 'vel', module: 'SetVelocityRandom', params: { speed: 1.5 } },
    { id: 'strip', module: 'AllocStrip' },
  ],
  update: [
    { id: 'drag', module: 'Drag', params: { coefficient: 6 } },
    { id: 'turb', module: 'Turbulence', params: { strength: 0.1, frequency: 1.5, speed: 0.5 } },
    { id: 'emit', module: 'EmitTrailEvents', params: { rate: 60 } },
    { id: 'age', module: 'AgeAndKill' },
  ],
  render: [
    {
      id: 'out',
      module: 'OutputStrip',
      params: {
        blend: 'additive',
        stripCount: 512,
        points: 32,
        eventCapacity: 16_384,
        pointLife: 0.15,
        widthStart: 0.025,
        widthEnd: 0.01,
        widthCurve: 1,
        alphaCurve: 1,
      },
    },
  ],
  userUpdate: { source: TRAILS_UPDATE },
};
