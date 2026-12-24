// X1-3 (decision 0030 §3): the catalogue's feature ids and the export targets' declarations.
import { describe, expect, it } from 'vitest';
import {
  FEATURE_IDS,
  FEATURES,
  isFeatureId,
  vfxModuleFeature,
  VFX_MODULES,
  SLOT_IDS,
  slotFeature,
} from './catalogue';
import { profileProblems, TARGET_PROFILES, targetProfile, WEBGPU_PROFILE } from './profiles';

describe('feature catalogue', () => {
  it('has unique ids with labels', () => {
    expect(new Set(FEATURE_IDS).size).toBe(FEATURE_IDS.length);
    for (const f of FEATURES) expect(f.label.length).toBeGreaterThan(0);
  });

  it('names one feature per VFX module type and per editable slot (0030 §3, C8 as of G0d)', () => {
    for (const m of VFX_MODULES) expect(isFeatureId(vfxModuleFeature(m))).toBe(true);
    for (const s of SLOT_IDS) expect(isFeatureId(slotFeature(s))).toBe(true);
    expect(vfxModuleFeature('Turbulence')).toBe('vfx.module.Turbulence');
    expect(FEATURE_IDS.filter((id) => id.startsWith('vfx.effect.'))).toEqual([]);
    expect(slotFeature('vfx.customModule')).toBe('slot:vfx.customModule');
  });

  it('holds the ids of decision 0030 §3', () => {
    for (const id of [
      'lighting.deferred',
      'shadows.directional',
      'sdf',
      'mesh.material',
      'post.bloom',
      'post.tonemap',
      'post.grade',
      'post.lut',
      'post.fullPass',
      'post.userPass',
      'vfx.lane',
      'vfx.trails',
      'vfx.fieldCoupling',
      'vfx.freeParticles',
      'field.grid',
      'capture.background',
      'capture.occlusion',
      'debug.frameCapture',
      'debug.gpuTimings',
    ])
      expect(isFeatureId(id)).toBe(true);
    expect(SLOT_IDS).toEqual([
      'surface',
      'sdf.map',
      'grade',
      'fullPass',
      'post',
      'vfx.customModule',
      'lane.acceleration',
      'fieldUpdate',
    ]);
  });
});

describe('target profiles', () => {
  it('webgpu lists every feature id (C8: a new feature needs its id there)', () => {
    const missing = FEATURE_IDS.filter((id) => !WEBGPU_PROFILE.features.includes(id));
    expect(missing).toEqual([]);
    expect(WEBGPU_PROFILE.unavailable ?? {}).toEqual({});
    expect(WEBGPU_PROFILE.provisional).toBeFalsy();
  });

  it('has webgpu and the provisional export players', () => {
    expect(TARGET_PROFILES.map((p) => p.id)).toEqual([
      'webgpu',
      'webgpu-player',
      'webgl2-palegl',
      'three',
    ]);
    expect(targetProfile('webgl2-palegl')?.shaderTarget).toBe('glsl-es-300');
    expect(targetProfile('three')?.shaderTarget).toBe('three');
    expect(targetProfile('webgl2-palegl')?.provisional).toBe(true);
    expect(targetProfile('three')?.provisional).toBe(true);
    expect(targetProfile('nope')).toBeUndefined();
  });

  it('every profile is consistent: known ids, each feature either listed or with a reason', () => {
    for (const p of TARGET_PROFILES) expect(profileProblems(p), p.id).toEqual([]);
  });

  it('profileProblems names an unknown id, a double entry and a feature without a reason', () => {
    const problems = profileProblems({
      id: 'x',
      label: 'X',
      shaderTarget: 'glsl-es-300',
      features: ['sdf', 'nope'],
      unavailable: { sdf: 'twice' },
    });
    expect(problems).toContain('x: unknown feature id nope');
    expect(problems).toContain('x: sdf is both listed and unavailable');
    expect(problems).toContain('x: post.bloom is neither listed nor unavailable (give a reason)');
  });
});
