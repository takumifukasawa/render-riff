import { FREE_PARTICLES_VFX } from './effects/free-particles';
import { describe, expect, it } from 'vitest';
import {
  checkEffectDoc,
  danglingVfxBindings,
  effectParamIds,
  effectTemplate,
  serializeEffectFile,
  vfxBlocksInfo,
} from './effect-api';
import { BUILTIN_EFFECTS, builtinEffectFile } from './effects';

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

describe('G1c effect api', () => {
  it('serializes as the built-in files are written', () => {
    const f = builtinEffectFile('pointcloud')!;
    expect(serializeEffectFile(JSON.parse(f.text))).toBe(f.text);
  });

  it('checkEffectDoc accepts a valid doc and returns its file text', () => {
    const doc = effectTemplate('mine');
    const r = checkEffectDoc('mine', doc);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.def.id).toBe('mine');
      expect(r.text).toBe(serializeEffectFile(doc));
    }
  });

  it('checkEffectDoc names the file and the module of an error', () => {
    const doc = clone(effectTemplate('mine')) as unknown as Record<string, unknown[]>;
    (doc['update'] as { module: string }[]).at(-1)!.module = 'NoSuchModule';
    const r = checkEffectDoc('mine', doc);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join('\n')).toMatch(/^vfx\/mine\.vfx\.json: update\.age/m);
    const id = checkEffectDoc('other', effectTemplate('mine'));
    expect(id.ok).toBe(false);
    const bad = checkEffectDoc('no-dash', effectTemplate('mine'));
    expect(bad.ok).toBe(false);
  });

  it('effectTemplate copies a built-in under a new id', () => {
    const t = effectTemplate('x', 'trails', 'X');
    expect(t.id).toBe('x');
    expect(t.name).toBe('X');
    expect(t.update).toEqual(BUILTIN_EFFECTS.get('trails')!.update);
    expect(() => effectTemplate('x', 'nope')).toThrow(/no built-in/);
  });

  it('dangling bindings: a removed module leaves its bound params as warnings', () => {
    const before = effectTemplate('mine');
    const ids = effectParamIds(before);
    expect(ids).toContain('throttle');
    expect(ids).toContain('life.min');
    const after = clone(before);
    after.initialize = after.initialize.filter((m) => m.id !== 'life');
    after.initialize.push({ id: 'life2', module: 'SetLifetime', params: { min: 0.1, max: 0.2 } });
    const bindings = [
      { source: 'MIDI slot 0', id: 'vfx.a.life.min' },
      { source: 'timeline show', id: 'vfx.b.life.max' },
      { source: 'timeline show', id: 'vfx.a.throttle' },
      { source: 'MIDI slot 1', id: 'vfx.other.life.min' },
    ];
    expect(danglingVfxBindings(['a', 'b'], before, bindings)).toEqual([]);
    const w = danglingVfxBindings(['a', 'b'], after, bindings);
    expect(w).toHaveLength(2);
    expect(w[0]).toMatch(/^MIDI slot 0: vfx\.a\.life\.min names no param of lane a/);
    expect(w[1]).toMatch(/^timeline show: vfx\.b\.life\.max/);
  });

  it('dangling bindings: vfx.free-particles.pointSize / .opacity follow the render module (U10)', () => {
    const def = clone(FREE_PARTICLES_VFX);
    def.update = []; // the acceleration module file has no part in it
    const bindings = ['throttle', 'pointSize', 'opacity', 'world.scale'].map((p) => ({
      source: 'MIDI',
      id: `vfx.free-particles.${p}`,
    }));
    const without = clone(def);
    without.render = [{ id: 'out', module: 'OutputPoint' }];
    // entity lanes, or the Engine's own lane while Stage 3 is closed
    for (const lanes of [['e1', 'e2'], ['free-particles']]) {
      expect(danglingVfxBindings(lanes, def, bindings)).toEqual([]);
      const w = danglingVfxBindings(lanes, without, bindings);
      expect(w.map((x) => x.split(' names')[0])).toEqual([
        'MIDI: vfx.free-particles.pointSize',
        'MIDI: vfx.free-particles.opacity',
      ]);
      expect(w[0]).toContain('OutputFreePoint');
    }
    // another effect does not own these ids
    expect(danglingVfxBindings(['e1'], effectTemplate('mine'), bindings)).toEqual([]);
  });

  it('VO1: a colour is three float params that name it; ids and types stay', () => {
    const colours = (module: string) =>
      vfxBlocksInfo()
        .modules.find((m) => m.module === module)!
        .params.filter((p) => p.color)
        .map((p) => [p.name, p.type, p.color!.name, p.color!.channel]);
    expect(colours('SetColor')).toEqual([
      ['r', 'float', 'rgb', 'r'],
      ['g', 'float', 'rgb', 'g'],
      ['b', 'float', 'rgb', 'b'],
    ]);
    expect(colours('OutputFreePoint')).toEqual(
      ['slow', 'fast'].flatMap((n) =>
        ['R', 'G', 'B'].map((c) => [n + c, 'float', n, c.toLowerCase()]),
      ),
    );
  });

  it('vfxBlocksInfo lists modules, attributes, params with units / ranges, and the constraints', () => {
    const info = vfxBlocksInfo();
    const drag = info.modules.find((m) => m.module === 'Drag')!;
    expect(drag.stage).toBe('update');
    expect(drag.params.length).toBeGreaterThan(0);
    expect(drag.params[0]!.doc.length).toBeGreaterThan(0);
    expect(info.modules.find((m) => m.module === 'PositionFromDepth')!.positionSource).toBe(true);
    expect(info.modules.some((m) => m.params.some((p) => p.unit !== undefined))).toBe(true);
    expect(
      info.modules.some((m) => m.params.some((p) => p.min !== undefined && p.max !== undefined)),
    ).toBe(true);
    expect(info.attributes).toContain('particle.position');
    expect(info.limits.paramSlots).toBe(64);
    const rules = info.constraints.map((c) => c.rule);
    expect(rules).toContain('emitter.count');
    expect(rules).toContain('trails.allocStrip');
    expect(rules).toContain('params.binding');
    expect(info.binds.map((b) => b.name)).toContain('particle.age01');
    expect(info.builtins).toContain('pointcloud');
    expect(JSON.parse(JSON.stringify(info))).toEqual(info);
  });
});
