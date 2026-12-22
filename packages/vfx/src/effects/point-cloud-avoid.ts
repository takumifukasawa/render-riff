/**
 * Field avoid demo (T308; dev flag VITE_VFX_POINTCLOUDAVOID_ON=1, field side VITE_FIELD_DEMO=1): a PointCloud-derived lane whose
 * points start on the background (non-human depth), accelerate toward the phone (+Z, the fake
 * sender's camera looks down -Z) and are pushed down the density gradient by `AvoidDensity`.
 * With the field splatting only people, the points swerve around the person (the fake sender's
 * moving cube) and leave a hole behind it. `SplatDensity` (weight 0 = off, live param
 * `vfx.pointcloudAvoid.splat.weight`) lets the points feed the field too.
 */
//
// G0d: the definition is the data file pointcloudAvoid.vfx.json; this module only re-exports it for the
// existing imports (the values above describe that file).
export { POINT_CLOUD_AVOID } from './index';
