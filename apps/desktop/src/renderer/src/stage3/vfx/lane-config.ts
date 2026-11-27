// The app's VFX lane config (pure: the editor lists the lane functions from it, the output side
// builds the lanes from it; T411).
import { parseLaneConfig, type LaneConfig } from '@render-riff/vfx';
import laneConfigJson from './lanes.config.json';

/** The checked-in lane config (lanes.config.json); invalid = error (fix the file). */
export function appLaneConfig(json: unknown = laneConfigJson): LaneConfig {
  const r = parseLaneConfig(json);
  if (!r.ok) throw new Error(`stage3/vfx/lanes.config.json: ${r.errors.join('; ')}`);
  return r.config;
}
