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
import type { EffectDef } from '../schema';

export const TRAILS_UPDATE = `// Trails update: return an acceleration (m/s^2) for one head.
// Drag and turbulence are update-stage blocks of the effect graph; this is the live-editable part.
vec3 update(vec3 position, vec3 velocity, float age, float lifetime, float time) {
    return vec3(0.0);
}
`;

export const TRAILS: EffectDef = {
  schema: 'render-riff.vfx-effect',
  version: 1,
  id: 'trails',
  name: 'Trails',
  capacity: 1024,
  nodes: [
    {
      id: 'spawn',
      block: 'SpawnFromDepth',
      params: {
        sampling: 'random',
        trigger: 'rate',
        rate: 200_000,
        minConfidence: 1,
        includeHuman: true,
        includeNonHuman: false,
      },
    },
    { id: 'life', block: 'SetLifetime', params: { min: 1.2, max: 1.6 } },
    { id: 'color', block: 'SetColorFromCapture', params: { gain: 1, alpha: 1 } },
    { id: 'vel', block: 'SetVelocityRandom', params: { speed: 1.5 } },
    { id: 'strip', block: 'AllocStrip' },
    { id: 'drag', block: 'Drag', params: { coefficient: 6 } },
    { id: 'turb', block: 'Turbulence', params: { strength: 0.1, frequency: 1.5, speed: 0.5 } },
    { id: 'emit', block: 'EmitTrailEvents', params: { rate: 60 } },
    { id: 'age', block: 'AgeAndKill' },
    {
      id: 'out',
      block: 'OutputStrip',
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
  edges: [{ from: { node: 'spawn', port: 'uv' }, to: { node: 'color', port: 'uv' } }],
  update: { source: TRAILS_UPDATE },
};
