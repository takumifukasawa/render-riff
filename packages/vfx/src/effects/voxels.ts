/**
 * Voxels (T307), LiMixer initial values (decision 0008): capacity 8192, spawn rate
 * 20000 x Throttle^2 per second at random capture samples (human only, confidence >= medium),
 * lifetime 0..0.4 s (random^12: mostly very short), cubes of 0.01 m that shrink over life,
 * positions snapped to a 0.01 m grid (at spawn and at draw), up force (0, 0.1, 0) m/s^2,
 * drag 3, turbulence strength 4 / frequency 10 / 6 octaves. Opaque lit cubes (OutputMesh).
 *
 * Default off (Throttle 0, asleep) like every lane.
 */
//
// G0d: the definition is the data file voxels.vfx.json; this module only re-exports it for the
// existing imports (the values above describe that file).
export { VOXELS } from './index';
