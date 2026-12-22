// G1d (decision 0043 #6): the lanes come from the scene (one per `particles` entity that names an
// effect file, `@render-riff/scene` `vfxInstancesOf`); the app's lane config file
// (`lanes.config.json`) is gone. What stays is the editor's list of lane effects: the built-in
// effects, one editable `update` function each (`vfx.<effect>.update`, shared by every entity that
// runs the effect).
import { LANE_EFFECTS, type LaneConfig } from '@render-riff/features';

const EDITOR_LANE_EFFECTS: LaneConfig = {
  version: 2,
  lanes: LANE_EFFECTS.map((effect) => ({ effect, params: {} })),
};

/** The built-in lane effects, in catalogue order (the output window loads their effect files; G2a-2: no lane `update` function any more). */
export function editorLaneEffects(): LaneConfig {
  return EDITOR_LANE_EFFECTS;
}
