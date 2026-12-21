// X1-5 (decision 0030 §2): the built-in effects take their display name and default `update` body
// from the catalogue (`@render-riff/features` lanes.ts), and the WebGPU parser accepts exactly
// what the catalogue's structural parser accepts for the checked-in lane config.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LANE_EFFECT_DEFAULTS,
  LANE_EFFECTS,
  laneEffectInfo,
  VFX_MODULES,
  parseLaneConfig as parseLaneConfigShape,
} from '@render-riff/features';
import { describe, expect, it } from 'vitest';
import { BLOCKS } from './blocks';
import { BUILTIN_EFFECT_LIST } from './effects';
import { effectForLane, parseLaneConfig } from './lanes';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const appJson = (): unknown =>
  JSON.parse(readFileSync(join(REPO, 'apps/desktop/src/shared/lanes.config.json'), 'utf8'));

describe('built-in effects vs the catalogue', () => {
  it('every module type of the block registry has its catalogue feature (0030 C8, G0d)', () => {
    expect([...BLOCKS.keys()].sort()).toEqual([...VFX_MODULES].sort());
  });

  it('the built-in effects are the catalogue lane effects, with its names and update bodies', () => {
    expect(BUILTIN_EFFECT_LIST.map((e) => e.id)).toEqual([...LANE_EFFECTS]);
    for (const e of BUILTIN_EFFECT_LIST) {
      const d = LANE_EFFECT_DEFAULTS[e.id as keyof typeof LANE_EFFECT_DEFAULTS];
      expect(e.name).toBe(d.name);
      expect(e.userUpdate.source).toBe(d.update);
    }
  });

  it('laneEffectInfo matches effectForLane for every lane of the app config', () => {
    const r = parseLaneConfig(appJson());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(parseLaneConfigShape(appJson())).toEqual(r);
    for (const entry of r.config.lanes) {
      const e = effectForLane(entry);
      expect(laneEffectInfo(entry)).toEqual({
        id: e.def.id,
        name: e.def.name,
        update: e.def.userUpdate.source,
      });
    }
  });
});
