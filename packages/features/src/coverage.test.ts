// X1-3 (decision 0030 §4 C8, revised by G0d): feature coverage. Every core component type with a
// renderer meaning, every VFX module type the built-in effect files use and every editable slot
// maps to a catalogue feature id (or the component is listed as core: every target draws it).
// Reads the app's lanes.config.json and packages/vfx/src/effects/*.vfx.json from disk (a
// whole-tree check: listed in scripts/vitest-related.mjs STRUCTURAL_TESTS). That every module type
// of the WebGPU block registry is in VFX_MODULES is checked on the vfx side
// (packages/vfx catalogue-defaults.test.ts: the catalogue cannot import the renderer).
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCoreRegistry } from '@render-riff/scene';
import { describe, expect, it } from 'vitest';
import { LANE_EFFECTS, SLOT_IDS } from './catalogue';
import { CORE_COMPONENT_TYPES, featureCoverageProblems, type CoverageInput } from './coverage';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const LANES_CONFIG = 'apps/desktop/src/shared/lanes.config.json';
const EFFECTS_DIR = 'packages/vfx/src/effects';

function appLaneEffects(): string[] {
  const json = JSON.parse(readFileSync(join(REPO, LANES_CONFIG), 'utf8')) as {
    lanes: { effect: string }[];
  };
  return json.lanes.map((l) => l.effect);
}

/** The module types of every built-in effect file (`<id>.vfx.json`, schema v2 stacks). */
function effectFileModules(): string[] {
  const out = new Set<string>();
  for (const f of readdirSync(join(REPO, EFFECTS_DIR)).filter((n) => n.endsWith('.vfx.json'))) {
    const def = JSON.parse(readFileSync(join(REPO, EFFECTS_DIR, f), 'utf8')) as Record<
      string,
      { module: string }[]
    >;
    for (const stage of ['emitter', 'initialize', 'update', 'render'])
      for (const m of def[stage] ?? []) out.add(m.module);
  }
  return [...out];
}

function coreComponents(): CoverageInput['components'] {
  return [...createCoreRegistry().components.values()]
    .filter((c) => c.owner === 'core')
    .map((c) => ({ id: c.id, feature: c.feature }));
}

const real = (): CoverageInput => ({
  components: coreComponents(),
  vfxModules: effectFileModules(),
  slots: SLOT_IDS,
});

describe('feature coverage (C8)', () => {
  it("the core component types, the effect files' modules and the slots are covered", () => {
    expect(effectFileModules().length).toBeGreaterThan(10);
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

  it('fails for an unmapped VFX module type (a user effect needs no feature of its own)', () => {
    const input = real();
    const problems = featureCoverageProblems({
      ...input,
      vfxModules: [...input.vfxModules, 'Sparkle'],
    });
    expect(problems).toEqual([
      'vfx module Sparkle has no feature vfx.module.Sparkle: add it to VFX_MODULES in packages/features catalogue.ts (the webgpu profile lists them all)',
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
        vfxModules: [],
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
