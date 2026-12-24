// VM1: names, "not in this scene" and the candidates of the MIDI slots' targets.
import { describe, expect, it } from 'vitest';
import { legacyVfxLaneEntity, type Scene } from '@render-riff/scene';
import type { DeclaredParam } from '../host/protocol';
import {
  midiCandidates,
  midiTargetDeaf,
  midiTargetMissing,
  midiTargetText,
  targetLeafId,
  targetOfLeaf,
  targetPicker,
} from './target-view';

const sceneOf = (...entities: ReturnType<typeof legacyVfxLaneEntity>[]) =>
  ({ scene: { entities }, runtime: { entities: [] } }) as unknown as {
    scene: Scene;
    runtime: Scene;
  };
const two = sceneOf(
  legacyVfxLaneEntity('particles', 'free-particles', 'Free Particles'),
  legacyVfxLaneEntity('e-dust', 'free-particles', 'Dust'),
  legacyVfxLaneEntity('sparks', 'voxels', 'Sparks'),
);
const names = new Map([
  ['particles', 'Free Particles'],
  ['e-dust', 'Dust'],
]);
const decl = (id: string, over: Partial<DeclaredParam> = {}): DeclaredParam => ({
  id,
  type: 'float',
  range: { min: 0, max: 1 },
  tuple: 0,
  value: 0,
  midi: true,
  ...over,
});

it('text: the entity by name, other ids as they are', () => {
  expect(midiTargetText('vfx.e-dust.throttle', names)).toBe('Dust Throttle');
  expect(midiTargetText('vfx.e-dust.out.opacity', names)).toBe('Dust out.opacity');
  expect(midiTargetText('vfx.gone.throttle', names)).toBe('vfx.gone.throttle');
  expect(midiTargetText('vfx.free-particles.throttle', names)).toBe(
    'First free particles Throttle',
  );
  expect(midiTargetText('background.frontFill', names)).toBe('background.frontFill');
  expect(midiTargetText(null, names)).toBe('unbound');
});

describe('midiTargetMissing', () => {
  it("an assignment is one entity's; a default follows its effect", () => {
    expect(midiTargetMissing('vfx.e-dust.throttle', true, two)).toBeNull();
    expect(midiTargetMissing('vfx.gone.throttle', true, two)).toMatch(/"gone"/);
    expect(midiTargetMissing('vfx.voxels.throttle', true, two)).toMatch(/"voxels"/);
    expect(midiTargetMissing('vfx.voxels.throttle', false, two)).toBeNull();
    expect(midiTargetMissing('vfx.trails.throttle', false, two)).toMatch(/trails/);
  });
  it('the free particles need one entity; other params and an unknown scene say nothing', () => {
    expect(midiTargetMissing('vfx.free-particles.throttle', false, two)).toBeNull();
    expect(midiTargetMissing('vfx.free-particles.throttle', false, sceneOf())).not.toBeNull();
    expect(midiTargetMissing('vfx.free-particles.world.x', true, sceneOf())).toBeNull();
    expect(midiTargetMissing('panic.mode', true, sceneOf())).toBeNull();
    expect(midiTargetMissing(null, true, sceneOf())).toBeNull();
    expect(midiTargetMissing('vfx.gone.throttle', true, null)).toBeNull();
  });
});

it('S1: midiTargetDeaf: a VFX param the output has but MIDI cannot drive', () => {
  const list = [
    decl('vfx.e.g.value', { range: null, midi: undefined } as never),
    decl('vfx.e.h.value'),
    decl('vfx.e.out.blend', { type: 'enum', midi: undefined } as never),
  ];
  expect(midiTargetDeaf('vfx.e.g.value', list)).toMatch(/no range.*VFX panel/);
  expect(midiTargetDeaf('vfx.e.out.blend', list)).toMatch(/not a param MIDI can drive/);
  for (const id of ['vfx.e.h.value', 'vfx.e.gone.value', 'vfx.e.throttle', 'bloom.knee', null])
    expect(midiTargetDeaf(id, list)).toBeNull();
  expect(midiTargetDeaf('vfx.e.g.value', null)).toBeNull();
});

describe('midiCandidates', () => {
  const declared = [
    decl('vfx.e-dust.throttle'),
    decl('vfx.e-dust.out.opacity'),
    decl('vfx.e-dust.out.blend', { type: 'enum', midi: undefined } as never),
    decl('vfx.free-particles.opacity', { aliasOf: 'vfx.particles.out.opacity' }),
    decl('vfx.free-particles.world.x'),
    decl('lighting.sun'),
  ];
  it('bindable, defaults, every Throttle of the scene, the MIDI-bindable params of the lanes', () => {
    const c = midiCandidates(two, declared);
    expect(new Set(c).size).toBe(c.length);
    expect(c).toEqual(
      expect.arrayContaining([
        'bloom.intensity',
        'panic.mode',
        'particles.reset',
        'vfx.free-particles.throttle',
        'vfx.particles.throttle',
        'vfx.e-dust.throttle',
        'vfx.sparks.throttle',
        'vfx.e-dust.out.opacity',
      ]),
    );
    expect(c.filter((id) => /blend|world|sun|vfx\.voxels|particles\.opacity/.test(id))).toEqual([]);
  });
  it('without a scene and an answer: the params outside the lanes', () => {
    const c = midiCandidates(null, null);
    expect(c.filter((id) => id.startsWith('vfx.'))).toEqual(['vfx.free-particles.throttle']);
  });
});

it('targetPicker: a tree by entity name, open at the current target', () => {
  const ids = [
    'vfx.e-dust.throttle',
    'vfx.e-dust.out.opacity',
    'vfx.sparks.throttle',
    'bloom.knee',
  ];
  const p = targetPicker(ids, names, 'vfx.e-dust.throttle', false);
  const all = (n: typeof p.nodes): typeof p.nodes =>
    n.flatMap((x) => [x, ...all([...(x.children ?? [])])]);
  const nodes = all(p.nodes);
  expect(nodes.map((n) => n.label)).toEqual(expect.arrayContaining(['vfx', 'Dust', 'throttle']));
  const leaf = nodes.find((n) => n.id === targetLeafId('vfx.e-dust.throttle'))!;
  expect(leaf.rawId).toBe('vfx.e-dust.throttle');
  expect(targetOfLeaf(leaf.id)).toBe('vfx.e-dust.throttle');
  expect(targetOfLeaf('status')).toBeNull();
  for (const g of p.expanded) expect(nodes.find((n) => n.id === g)?.children).toBeDefined();
  expect(p.expanded).toHaveLength(2); // vfx, Dust
  expect(nodes.at(-1)).toMatchObject({ id: 'status', disabled: true });
  expect(targetPicker(ids, names, null, true).expanded).toEqual([]);
});

describe('M3R1 (S1): params of materials and post passes', () => {
  const declared = [
    decl('material.wash.roughness'),
    decl('material.wash.color', { type: 'vec3', midi: undefined } as never),
    decl('post.fade.mix'),
    decl('vfx.e-dust.out.opacity'),
  ];
  const files = {
    params: new Set(['material.wash.roughness', 'material.old.roughness', 'post.fade.mix']),
    materials: new Set(['wash']),
  };

  it('are offered when MIDI can drive them, without the stage-3 lanes too', () => {
    const running = midiCandidates(two, declared);
    expect(running).toEqual(
      expect.arrayContaining([
        'material.wash.roughness',
        'post.fade.mix',
        'vfx.e-dust.out.opacity',
      ]),
    );
    expect(running).not.toContain('material.wash.color');
    const closed = midiCandidates(two, declared, false);
    expect(closed).toEqual(expect.arrayContaining(['material.wash.roughness', 'post.fade.mix']));
    expect(closed).not.toContain('vfx.e-dust.out.opacity');
  });

  it('stand under Material > id > param and Post > id > param, open at the current one', () => {
    const ids = ['bloom.knee', 'post.fade.mix', 'material.wash.roughness', 'material.wash.a.b'];
    const p = targetPicker(ids, names, 'material.wash.roughness', true);
    expect(p.nodes.map((n) => n.label)).toEqual(['Material', 'Post', 'bloom.knee']);
    const wash = p.nodes[0]!.children![0]!;
    expect(wash.label).toBe('wash');
    expect(wash.children!.map((n) => [n.label, n.rawId])).toEqual([
      ['roughness', 'material.wash.roughness'],
      ['a.b', 'material.wash.a.b'],
    ]);
    expect(p.nodes[1]!.children![0]).toMatchObject({ label: 'fade', children: [{ label: 'mix' }] });
    expect(p.expanded).toEqual([p.nodes[0]!.id, wash.id]);
  });

  it('a target that leads nowhere says why; nothing is said before the output told', () => {
    const why = (id: string) => midiTargetMissing(id, true, two, files);
    expect(why('material.wash.roughness')).toBeNull();
    expect(why('post.fade.mix')).toBeNull();
    expect(why('material.gone.roughness')).toMatch(/no mesh of this scene uses a material "gone"/);
    expect(why('material.old.roughness')).toMatch(/no mesh/); // its params are still there
    expect(why('material.wash.nope')).toMatch(/material "wash" has no param "nope"/);
    expect(why('post.gone.mix')).toMatch(/no post pass "gone"/);
    expect(midiTargetMissing('material.gone.roughness', true, two)).toBeNull();
  });

  it('a param without a range is deaf', () => {
    const loose = [decl('material.wash.width', { range: null, midi: undefined } as never)];
    expect(midiTargetDeaf('material.wash.width', loose)).toMatch(/no range.*"min" and "max"/);
  });
});
