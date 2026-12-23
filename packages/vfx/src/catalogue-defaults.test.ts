// X1-5 (decision 0030 §2): the built-in effects take their display name and default `update` body
// from the catalogue (`@render-riff/features` lanes.ts), and the WebGPU parser accepts exactly
// what the catalogue's structural parser accepts for the checked-in lane config.
import {
  LANE_EFFECT_DEFAULTS,
  LANE_EFFECTS,
  laneEffectInfo,
  VFX_MODULES,
  parseLaneConfig as parseLaneConfigShape,
} from '@render-riff/features';
import { describe, expect, it } from 'vitest';
import { BLOCKS } from './blocks';
import { VALUE_MODULE } from './blocks-value';
import { BUILTIN_EFFECT_LIST } from './effects';
import { effectForLane, parseLaneConfig } from './lanes';

// G1d: no app lane config file any more; a config of the catalogue lane effects stands in
const appJson = (): unknown => ({
  version: 2,
  lanes: LANE_EFFECTS.map((effect) => ({ effect, params: {} })),
});

describe('built-in effects vs the catalogue', () => {
  it('every module type of the block registry has its catalogue feature (0030 C8, G0d)', () => {
    // Value's BlockDef is made per stack entry (VX1), so it is not in the registry
    expect([...BLOCKS.keys(), VALUE_MODULE].sort()).toEqual([...VFX_MODULES].sort());
  });

  it('the built-in effects are the catalogue lane effects, with its names', () => {
    expect(BUILTIN_EFFECT_LIST.map((e) => e.id)).toEqual([...LANE_EFFECTS]);
    for (const e of BUILTIN_EFFECT_LIST) {
      const d = LANE_EFFECT_DEFAULTS[e.id as keyof typeof LANE_EFFECT_DEFAULTS];
      expect(e.name).toBe(d.name);
    }
  });

  it('laneEffectInfo matches effectForLane for every lane of the app config', () => {
    const r = parseLaneConfig(appJson());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(parseLaneConfigShape(appJson())).toEqual(r);
    for (const entry of r.config.lanes) {
      const e = effectForLane(entry);
      expect(laneEffectInfo(entry)).toMatchObject({ id: e.def.id, name: e.def.name });
    }
  });
});
