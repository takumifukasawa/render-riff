// The app's VFX lane config (pure: the editor lists the lane functions from it, the output side
// builds the lanes from it; T411). Schema + structural parse: `@render-riff/features` (X1-5); the
// output's VfxLayer validates the param overrides against its blocks when it builds the lanes.
import { parseLaneConfig, type LaneConfig } from '@render-riff/features';
import laneConfigJson from './lanes.config.json';

/** The checked-in lane config (lanes.config.json); invalid = error (fix the file). */
export function appLaneConfig(json: unknown = laneConfigJson): LaneConfig {
  const r = parseLaneConfig(json);
  if (!r.ok) throw new Error(`shared/lanes.config.json: ${r.errors.join('; ')}`);
  return r.config;
}
