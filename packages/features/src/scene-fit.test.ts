// F6-1: sceneFit reports what an export target lacks for a scene, per element.
import { describe, expect, it } from 'vitest';
import {
  createCoreRegistry,
  registerComponentType,
  type Entity,
  type Scene,
  SCENE_VERSION,
} from '@render-riff/scene';
import { WEBGPU_PLAYER_PROFILE, WEBGPU_PROFILE, profileProblems, targetProfile } from './profiles';
import { sceneFit } from './scene-fit';

const entity = (id: string, components: Entity['components']): Entity => ({
  id,
  name: id,
  parent: null,
  transform: { t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] },
  components,
});
const scene = (...entities: Entity[]): Scene => ({ version: SCENE_VERSION, entities });
const comp = (type: string, data: Record<string, unknown> = {}) => ({
  id: `c-${type}`,
  type,
  data,
});

function registry() {
  const r = createCoreRegistry();
  registerComponentType(r, {
    id: 'iphoneSource',
    label: 'iPhone Source',
    icon: 'iphone',
    owner: 'iphone',
    addable: true,
    primary: true,
    defaultData: () => ({ enabled: true }),
    systems: ['capture'],
  });
  registerComponentType(r, {
    id: 'futureThing',
    label: 'Future',
    icon: 'x',
    owner: 'core',
    addable: false,
    feature: 'not.a.feature',
    defaultData: () => ({}),
  });
  return r;
}

describe('webgpu-player profile', () => {
  it('is the editor renderer minus capture and debug tools, and is consistent', () => {
    expect(targetProfile('webgpu-player')).toBe(WEBGPU_PLAYER_PROFILE);
    expect(profileProblems(WEBGPU_PLAYER_PROFILE)).toEqual([]);
    const lacking = WEBGPU_PROFILE.features.filter(
      (f) => !WEBGPU_PLAYER_PROFILE.features.includes(f),
    );
    expect(lacking.sort()).toEqual(
      ['capture.background', 'capture.occlusion', 'debug.frameCapture', 'debug.gpuTimings'].sort(),
    );
    expect(Object.keys(WEBGPU_PLAYER_PROFILE.unavailableModules ?? {}).sort()).toEqual([
      'render-riff/iphone',
      'render-riff/midi',
    ]);
  });
});

describe('sceneFit', () => {
  const ctx = { registry: registry() };

  it('a plain scene fits', () => {
    const s = scene(
      entity('m', [comp('mesh')]),
      entity('l', [comp('light')]),
      entity('sdf', [comp('sdf', { map: 'sphere.glsl' })]),
    );
    expect(sceneFit(s, WEBGPU_PLAYER_PROFILE, ctx)).toEqual([]);
  });

  it('M2e: a mesh that names a material file needs mesh.material; a plain mesh nothing', () => {
    const s = scene(
      entity('Plain', [comp('mesh')]),
      entity('Red', [comp('mesh', { material: 'red' })]),
    );
    expect(sceneFit(s, WEBGPU_PLAYER_PROFILE, ctx)).toEqual([]);
    const out = sceneFit(s, targetProfile('webgl2-palegl')!, ctx);
    expect(out.map((p) => [p.element, p.feature, p.degrade])).toEqual([
      [
        { kind: 'component', entityId: 'Red', componentId: 'c-mesh' },
        'mesh.material',
        'unsupported',
      ],
    ]);
  });

  it('reports an iPhone component (plugin + capture feature) as running without input', () => {
    const s = scene(entity('Cam', [comp('iphoneSource')]));
    const out = sceneFit(s, WEBGPU_PLAYER_PROFILE, ctx);
    expect(out).toEqual([
      expect.objectContaining({
        element: { kind: 'component', entityId: 'Cam', componentId: 'c-iphoneSource' },
        plugin: 'render-riff/iphone',
        degrade: 'runs-without-input',
      }),
      expect.objectContaining({
        element: { kind: 'component', entityId: 'Cam', componentId: 'c-iphoneSource' },
        feature: 'capture.background',
        degrade: 'runs-without-input',
      }),
    ]);
    expect(out[0]!.message).toContain('Cam');
  });

  it('reports script imports of the iphone / midi plugins; ignores a plugin that is fine', () => {
    const out = sceneFit(scene(), WEBGPU_PLAYER_PROFILE, {
      ...ctx,
      usedModules: ['render-riff/midi', 'render-riff/iphone', 'render-riff/vfx', 'render-riff'],
    });
    expect(out.map((p) => [p.element, p.degrade])).toEqual([
      [{ kind: 'plugin', id: 'render-riff/midi' }, 'runs-without-input'],
      [{ kind: 'plugin', id: 'render-riff/iphone' }, 'runs-without-input'],
    ]);
  });

  it('maps VFX entities to the per-module feature ids of their effect', () => {
    const s = scene(entity('Sparks', [comp('particles', { lane: 'sparks' })]));
    const withModules = { ...ctx, effectModules: () => ['SpawnRate', 'Turbulence'] };
    expect(sceneFit(s, WEBGPU_PLAYER_PROFILE, withModules)).toEqual([]);
    // a profile without compute lanes reports lane + each module, by feature id
    const noVfx = {
      ...WEBGPU_PLAYER_PROFILE,
      id: 'x',
      features: WEBGPU_PLAYER_PROFILE.features.filter(
        (f) => f !== 'vfx.module.Turbulence' && f !== 'vfx.lane',
      ),
      unavailable: {
        ...WEBGPU_PLAYER_PROFILE.unavailable,
        'vfx.module.Turbulence': 'no turbulence',
        'vfx.lane': 'no lanes',
      },
    };
    const out = sceneFit(s, noVfx, withModules);
    expect(out.map((p) => p.feature).sort()).toEqual(['vfx.lane', 'vfx.module.Turbulence']);
    expect(out.every((p) => p.degrade === 'unsupported')).toBe(true);
    const mod = out.find((p) => p.feature === 'vfx.module.Turbulence')!;
    expect(mod.element).toEqual({ kind: 'entity', entityId: 'Sparks' });
    expect(mod.reason).toBe('no turbulence');
  });

  it('skips a switched-off particles component', () => {
    const s = scene(entity('S', [comp('particles', { lane: 'sparks', enabled: false })]));
    const noVfx = { ...WEBGPU_PLAYER_PROFILE, features: [], unavailable: {} };
    expect(sceneFit(s, noVfx, { ...ctx, effectModules: () => ['SpawnRate'] })).toEqual([]);
  });

  it('reports unknown feature ids instead of ignoring them', () => {
    const s = scene(
      entity('F', [comp('futureThing')]),
      entity('P', [comp('particles', { lane: 'weird' })]),
    );
    const out = sceneFit(s, WEBGPU_PLAYER_PROFILE, {
      ...ctx,
      effectModules: () => ['NoSuchModule'],
    });
    expect(out.map((p) => [p.feature, p.degrade])).toEqual([
      ['not.a.feature', 'unsupported'],
      ['vfx.module.NoSuchModule', 'unsupported'],
    ]);
    expect(out[0]!.reason).toContain('unknown feature');
  });

  it('reports a VFX entity whose effect is unknown to the context', () => {
    const s = scene(entity('P', [comp('particles', { lane: 'gone' })]));
    const out = sceneFit(s, WEBGPU_PLAYER_PROFILE, { ...ctx, effectModules: () => undefined });
    expect(out).toHaveLength(1);
    expect(out[0]!.element).toEqual({ kind: 'entity', entityId: 'P' });
    expect(out[0]!.degrade).toBe('unsupported');
  });

  it('degrades editor-only features as dropped', () => {
    const r = registry();
    registerComponentType(r, {
      id: 'dbg',
      label: 'D',
      icon: 'x',
      owner: 'core',
      addable: false,
      feature: 'debug.frameCapture',
      defaultData: () => ({}),
    });
    const out = sceneFit(scene(entity('D', [comp('dbg')])), WEBGPU_PLAYER_PROFILE, { registry: r });
    expect(out.map((p) => p.degrade)).toEqual(['dropped']);
  });
});
