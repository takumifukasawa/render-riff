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
//
// G0d: the definition is the data file trails.vfx.json; this module only re-exports it for the
// existing imports (the values above describe that file).
export { TRAILS } from './index';
