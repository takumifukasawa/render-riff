// FX-FP: the effect files a project gets on first use (the lane-config built-ins + the free
// particles) and the one lane <-> effect id mapping of the free particles.
import { describe, expect, it } from 'vitest';
import {
  FREE_ACCELERATION_MODULE,
  FREE_ACCELERATION_MODULE_FILE,
  FREE_PARTICLES_VFX,
} from './free-particles';
import { BUILTIN_EFFECTS, builtinEffectFile } from './index';
import {
  FREE_PARTICLES_EFFECT_ID,
  PROJECT_SEEDED_EFFECT_IDS,
  effectIdOfLane,
  effectSeedFile,
  laneOfEffectId,
  moduleSeedText,
} from './project-seeds';

describe('project effect seeds', () => {
  it('maps lane free-particles <-> effect freeParticles, every other name to itself', () => {
    expect(FREE_PARTICLES_EFFECT_ID).toBe(FREE_PARTICLES_VFX.id);
    expect(effectIdOfLane('free-particles')).toBe('freeParticles');
    expect(laneOfEffectId('freeParticles')).toBe('free-particles');
    for (const id of ['pointcloud', 'trails', 'myEffect', '']) {
      expect(effectIdOfLane(id)).toBe(id);
      expect(laneOfEffectId(id)).toBe(id);
    }
  });

  it('seeds the built-ins and the free particles (vfx/freeParticles.vfx.json)', () => {
    expect(PROJECT_SEEDED_EFFECT_IDS).toEqual([...BUILTIN_EFFECTS.keys(), 'freeParticles']);
    for (const id of BUILTIN_EFFECTS.keys()) expect(effectSeedFile(id)).toBe(builtinEffectFile(id));
    const f = effectSeedFile('freeParticles')!;
    expect(f.file).toBe('freeParticles.vfx.json');
    expect(JSON.parse(f.text)).toEqual(FREE_PARTICLES_VFX);
    expect(effectSeedFile('free-particles')).toBeNull();
    expect(effectSeedFile('sparks')).toBeNull();
  });

  it('seeds the acceleration module file the free-particles effect names', () => {
    expect(moduleSeedText(FREE_ACCELERATION_MODULE_FILE)).toBe(FREE_ACCELERATION_MODULE);
    expect(moduleSeedText('pointcloudUpdate.glsl')).toBeUndefined();
  });
});
