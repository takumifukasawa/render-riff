// X1-5 (decision 0030 §2): the lane-config schema + parser, lane ids and the lane effects'
// neutral defaults live in the catalogue. The app's lanes.config.json round-trips through it.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { featureLabel, LANE_EFFECTS, laneEffectFeature } from './catalogue';
import {
  FREE_PARTICLES_LANE_ID,
  LANE_CONFIG_VERSION,
  LANE_EFFECT_DEFAULTS,
  laneEffectInfo,
  parseLaneConfig,
  THROTTLE_PARAM,
} from './lanes';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const LANES_CONFIG = 'apps/desktop/src/shared/lanes.config.json';
const appJson = (): unknown => JSON.parse(readFileSync(join(REPO, LANES_CONFIG), 'utf8'));

describe('lane config (catalogue)', () => {
  it('lanes.config.json round-trips: parse(json).config equals the json', () => {
    const json = appJson();
    const r = parseLaneConfig(json);
    expect(r).toEqual({ ok: true, config: json });
    if (r.ok) expect(parseLaneConfig(JSON.parse(JSON.stringify(r.config)))).toEqual(r);
  });

  it('rejects version 1, a bad shape, unknown effects, duplicates and MIDI fields', () => {
    const bad = (lanes: unknown[]) => parseLaneConfig({ version: LANE_CONFIG_VERSION, lanes });
    const v1 = parseLaneConfig({ version: 1, lanes: [] });
    expect(v1.ok).toBe(false);
    if (!v1.ok) expect(v1.errors[0]).toMatch(/vfx\.pointcloud\.throttle/);
    expect(parseLaneConfig({ lanes: [] })).toEqual({
      ok: false,
      errors: ['lane config: expected { version: 2, lanes: [...] }'],
    });
    expect(bad([{ effect: 'nope' }])).toEqual({
      ok: false,
      errors: ['lanes[0].effect: unknown effect "nope"'],
    });
    expect(bad([{ effect: 'pointcloud' }, { effect: 'pointcloud' }]).ok).toBe(false);
    expect(bad([{ effect: 'pointcloud', throttleMidiSlot: 0 }]).ok).toBe(false);
    expect(bad([{ effect: 'pointcloud', params: { spawn: 3 } }]).ok).toBe(false);
    expect(bad([{ effect: 'pointcloud' }])).toEqual({
      ok: true,
      config: { version: 2, lanes: [{ effect: 'pointcloud', params: {} }] },
    });
  });

  it('a renderer adds its own checks: known effects and per-entry validation', () => {
    const effects = new Set(['a']);
    const r = parseLaneConfig(
      { version: 2, lanes: [{ effect: 'a', params: { n: { x: 1 } } }, { effect: 'pointcloud' }] },
      {
        effects,
        checkEntry: (e) => {
          if (e.params['n']?.['x'] === 1) throw new Error('x must not be 1');
        },
      },
    );
    expect(r).toEqual({
      ok: false,
      errors: ['lanes[0]: x must not be 1', 'lanes[1].effect: unknown effect "pointcloud"'],
    });
  });

  it('every lane effect has its defaults; laneEffectInfo names a lane by its effect', () => {
    expect(Object.keys(LANE_EFFECT_DEFAULTS)).toEqual([...LANE_EFFECTS]);
    for (const e of LANE_EFFECTS) {
      const info = laneEffectInfo({ effect: e, params: {} });
      expect(info.id).toBe(e);
      expect(info.name).toBe(LANE_EFFECT_DEFAULTS[e].name);
      expect(info.update).toMatch(/vec3 update\(vec3 position/);
    }
    expect(() => laneEffectInfo({ effect: 'nope', params: {} })).toThrow(/unknown effect nope/);
  });

  it('lane ids and the Throttle param id', () => {
    expect(FREE_PARTICLES_LANE_ID).toBe('free-particles');
    expect(THROTTLE_PARAM).toBe('throttle');
  });

  it('one display name per effect: the editor names are unchanged and the feature label derives from them', () => {
    expect(LANE_EFFECTS.map((e) => LANE_EFFECT_DEFAULTS[e].name)).toEqual([
      'Point cloud',
      'Voxels',
      'Trails',
      'Point cloud (field avoid demo)',
    ]);
    for (const e of LANE_EFFECTS)
      expect(featureLabel(laneEffectFeature(e))).toBe(`VFX · ${LANE_EFFECT_DEFAULTS[e].name}`);
  });
});
