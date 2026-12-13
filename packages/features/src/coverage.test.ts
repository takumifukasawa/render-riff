// X1-3 (decision 0030 §4 C8): feature coverage. Every core component type with a renderer meaning,
// every effect of the app's lane config and every editable slot maps to a catalogue feature id
// (or the component is listed as core: every target draws it). Reads the app's lanes.config.json
// from disk (a whole-tree check: listed in scripts/vitest-related.mjs STRUCTURAL_TESTS).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCoreRegistry } from '@render-riff/scene';
import { describe, expect, it } from 'vitest';
import { LANE_EFFECTS, SLOT_IDS } from './catalogue';
import { CORE_COMPONENT_TYPES, featureCoverageProblems, type CoverageInput } from './coverage';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const LANES_CONFIG = 'apps/desktop/src/renderer/src/stage3/vfx/lanes.config.json';

function appLaneEffects(): string[] {
  const json = JSON.parse(readFileSync(join(REPO, LANES_CONFIG), 'utf8')) as {
    lanes: { effect: string }[];
  };
  return json.lanes.map((l) => l.effect);
}

function coreComponents(): CoverageInput['components'] {
  return [...createCoreRegistry().components.values()]
    .filter((c) => c.owner === 'core')
    .map((c) => ({ id: c.id, feature: c.feature }));
}

const real = (): CoverageInput => ({
  components: coreComponents(),
  laneEffects: appLaneEffects(),
  slots: SLOT_IDS,
});

describe('feature coverage (C8)', () => {
  it('the core component types, the lane config and the slots are covered', () => {
    expect(featureCoverageProblems(real())).toEqual([]);
  });

  it('the catalogue lists the effects of lanes.config.json', () => {
    expect([...LANE_EFFECTS]).toEqual(appLaneEffects());
  });

  it('core types name the features that give them meaning', () => {
    const byId = new Map(coreComponents().map((c) => [c.id, c.feature]));
    expect(byId.get('sdf')).toBe('sdf');
    expect(byId.get('particles')).toBe('vfx.lane');
    expect(byId.get('postProcess')).toBe('post.tonemap');
    expect(byId.get('mesh')).toBeUndefined();
    expect(CORE_COMPONENT_TYPES).toContain('mesh');
  });

  it('fails for an unmapped lane effect', () => {
    const input = real();
    const problems = featureCoverageProblems({
      ...input,
      laneEffects: [...input.laneEffects, 'sparks'],
    });
    expect(problems).toEqual([
      'lane effect sparks has no feature vfx.effect.sparks: add it to packages/features catalogue.ts (LANE_EFFECTS) and to the webgpu profile',
    ]);
  });

  it('fails for an unmapped component, an unknown feature id and a stale core entry', () => {
    const problems = featureCoverageProblems(
      {
        components: [
          { id: 'fog' },
          { id: 'mesh', feature: 'post.fog' },
          { id: 'sdf', feature: 'sdf' },
        ],
        laneEffects: [],
        slots: ['grade', 'paint'],
      },
      ['mesh', 'gone'],
    );
    expect(problems).toEqual([
      'component type fog has no feature: set ComponentTypeDef.feature to a catalogue feature id, or list it in CORE_COMPONENT_TYPES when every target draws it',
      'component type mesh names unknown feature post.fog (packages/features catalogue.ts)',
      'component type mesh is in CORE_COMPONENT_TYPES and names feature post.fog: keep one',
      'slot paint has no feature slot:paint: add it to SLOT_IDS in packages/features catalogue.ts',
      'CORE_COMPONENT_TYPES lists gone, which is not a registered core component type',
    ]);
  });
});
