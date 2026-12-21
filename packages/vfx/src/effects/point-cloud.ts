/**
 * PointCloud (M1), LiMixer initial values (decision 0008): capacity 98304, a grid burst of
 * ~320x240 samples per depth refresh, quad size 0.004 m, confidence >= medium, human only.
 * Lifetime is a little over one capture interval so the cloud is refreshed, not accumulated.
 */
//
// G0d: the definition is the data file pointcloud.vfx.json; this module only re-exports it for the
// existing imports (the values above describe that file).
export { POINT_CLOUD } from './index';
