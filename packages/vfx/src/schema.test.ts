import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BLOCKS, type BlockDef } from './blocks';
import { BUILTIN_EFFECT_LIST } from './effects';
import { POINT_CLOUD } from './effects/point-cloud';
import { withoutAccel } from './__fixtures__/g2a';
import {
  dropUserUpdate,
  VFX_PARAM_SLOTS,
  upgradeEffectV1,
  validateEffect,
  type EffectDef,
  type EffectDefV1,
} from './schema';

const clone = (): EffectDef => JSON.parse(JSON.stringify(POINT_CLOUD)) as EffectDef;
const errorsOf = (v: unknown, blocks?: ReadonlyMap<string, BlockDef>): string[] => {
  const r = validateEffect(v, blocks);
  return r.ok ? [] : r.errors;
};
/** The 4 built-in effects as schema v1 (written at fc62e93, before G0b). */
const V1 = JSON.parse(
  readFileSync(`${__dirname}/__fixtures__/g0b-before/effects-v1.json`, 'utf8'),
) as EffectDefV1[];
const v1 = (id: string): EffectDefV1 =>
  JSON.parse(JSON.stringify(V1.find((d) => d.id === id))) as EffectDefV1;

describe('effect schema (v2 stacks)', () => {
  it('accepts PointCloud and survives a JSON round trip', () => {
    const r = validateEffect(JSON.parse(JSON.stringify(POINT_CLOUD)));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.effect.emitter.block.id).toBe('SpawnRate');
    expect(r.effect.initialize.map((n) => n.id)).toEqual(['spawn', 'life', 'size', 'color']);
    expect(r.effect.update.map((n) => n.id)).toEqual(['age']);
    expect(r.effect.render.block.id).toBe('OutputQuad');
    expect(r.effect.locals.get('color.uv')).toEqual({ module: 'spawn', port: 'uv' });
  });

  it('fills defaults, converts to f32 and assigns slots (emitter params are CPU only)', () => {
    const r = validateEffect(POINT_CLOUD);
    if (!r.ok) throw new Error(r.errors.join());
    expect(r.effect.emitter.raw['rate']).toBe(10000); // default
    expect(r.effect.emitter.slots).toEqual({});
    const s = r.effect.initialize[0]!;
    expect(s.values['includeHuman']).toBe(1);
    expect(s.values['includeNonHuman']).toBe(0);
    expect(s.values['sampling']).toBe(0); // enum index of 'grid'
    expect(s.slots['sampling']).toBe(0);
    expect(r.effect.paramValues[s.slots['gridCols']!]).toBe(320);
    expect(r.effect.paramValues).toHaveLength(VFX_PARAM_SLOTS);
    const size = r.effect.initialize.find((n) => n.id === 'size')!;
    expect(r.effect.paramValues[size.slots['size']!]).toBeCloseTo(0.004);
  });

  it('rejects wrong version / schema / capacity / ids / stacks', () => {
    expect(errorsOf({ ...clone(), version: 3 })).toContainEqual(expect.stringMatching(/^version/));
    expect(errorsOf({ ...clone(), schema: 'x' })).toContainEqual(expect.stringMatching(/^schema/));
    expect(errorsOf({ ...clone(), capacity: 0 })).toContainEqual(
      expect.stringMatching(/^capacity/),
    );
    expect(errorsOf({ ...clone(), capacity: 1.5 })).toContainEqual(
      expect.stringMatching(/^capacity/),
    );
    expect(errorsOf({ ...clone(), id: '1bad' })).toContainEqual(expect.stringMatching(/^id/));
    expect(errorsOf({ ...clone(), update: undefined })).toContainEqual(
      'update: expected an array of modules',
    );
    expect(errorsOf(null)).toEqual(['effect: expected an object']);
  });

  it('module errors carry <stage>.<module id>: unknown modules / params, bad values', () => {
    const e = clone();
    e.update.push({ id: 'x', module: 'Nope' });
    expect(errorsOf(e)).toContainEqual('update.x.module: unknown module "Nope"');
    const p = clone();
    p.initialize[0]!.params = {
      minConfidence: 3,
      includeHuman: 'yes',
      sampling: 'hex',
      bogus: 1,
      rate: 5,
    };
    const errs = errorsOf(p);
    expect(errs).toContainEqual(
      expect.stringMatching(/^initialize\.spawn\.params\.minConfidence: 3 is out of range/),
    );
    expect(errs).toContainEqual('initialize.spawn.params.includeHuman: expected a boolean');
    expect(errs).toContainEqual('initialize.spawn.params.sampling: expected one of grid | random');
    expect(errs).toContainEqual(
      'initialize.spawn.params.bogus: PositionFromDepth has no param "bogus"',
    );
    expect(errs).toContainEqual(
      expect.stringMatching(/^initialize\.spawn\.params\.rate: .*moved it to the emitter/),
    );
    const i = clone();
    i.initialize[0]!.params = { gridCols: 32.5 };
    expect(errorsOf(i)).toContainEqual('initialize.spawn.params.gridCols: expected an integer');
    const wrongStack = clone();
    wrongStack.initialize.push({ id: 'drag', module: 'Drag' });
    expect(errorsOf(wrongStack)).toContainEqual(
      'initialize.drag: Drag is a update module, it cannot be in initialize',
    );
  });

  it('enforces stack cardinality, the position source and duplicate ids', () => {
    const noEmit = clone();
    noEmit.emitter = [];
    expect(errorsOf(noEmit)).toContainEqual('emitter: exactly one module is required (got none)');
    const twoOut = clone();
    twoOut.render.push({ id: 'out2', module: 'OutputPoint' });
    expect(errorsOf(twoOut)).toContainEqual(
      'render: exactly one module is required (got out, out2)',
    );
    const noKill = clone();
    noKill.update = [];
    expect(errorsOf(noKill)).toContainEqual(expect.stringMatching(/^update: .*AgeAndKill/));
    const noSource = clone();
    noSource.initialize.shift();
    expect(errorsOf(noSource)).toContainEqual(
      'initialize: the first module must be a spawn position source (PositionFromDepth | FreeSpawn), got initialize.life (SetLifetime)',
    );
    const dup = clone();
    dup.update.push({ id: 'life', module: 'Drag' });
    expect(errorsOf(dup)).toContainEqual('update.life: duplicate module id "life"');
  });

  it('local.*: a missing producer of local.uv is an error naming the module', () => {
    // local.* does not cross kernels: an update module reading local.uv has no writer
    const reader: BlockDef = {
      ...BLOCKS.get('Drag')!,
      id: 'ReadsUv',
      reads: ['local.uv'],
      inputs: [{ name: 'uv', type: 'vec2' }],
    };
    const blocks = new Map([...BLOCKS, [reader.id, reader]]);
    const e = clone();
    e.update.unshift({ id: 'warp', module: 'ReadsUv' });
    expect(errorsOf(e, blocks)).toContainEqual(
      'update.warp: ReadsUv reads local.uv, but no earlier update module writes it',
    );
    const early = clone();
    early.initialize = [
      early.initialize[0]!,
      { id: 'tint', module: 'SetColorFromCapture' },
      ...early.initialize.slice(1),
    ];
    expect(errorsOf(early)).toEqual([]);
  });

  it('accepts a module touching particle.user (G2a: the kernel Particle has it)', () => {
    const user: BlockDef = { ...BLOCKS.get('Drag')!, id: 'UsesUser', reads: ['particle.user'] };
    const e = clone();
    e.update.unshift({ id: 'u', module: 'UsesUser' });
    expect(errorsOf(e, new Map([...BLOCKS, [user.id, user]]))).toEqual([]);
  });

  it('a pre-G2a file with userUpdate reads without it (the post kernel integrates)', () => {
    const old = { ...clone(), userUpdate: { source: 'vec3 update() {}' } } as Record<
      string,
      unknown
    >;
    const r = validateEffect(old);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.effect.update.map((n) => n.id)).toEqual(['age']);
    expect('userUpdate' in r.effect.def).toBe(false);
  });

  it('more than VFX_PARAM_SLOTS GPU params is an error with the count', () => {
    const big = clone();
    for (let k = 0; k < 15; k++) big.initialize.push({ id: `c${k}`, module: 'SetColor' });
    expect(errorsOf(big)).toContainEqual(
      expect.stringMatching(
        new RegExp(`^params: \\d+ param slots used, at most ${VFX_PARAM_SLOTS}$`),
      ),
    );
  });
});

describe('schema v1 -> v2', () => {
  it('converts the 4 pre-G0b built-in effects to their v2 definitions', () => {
    for (const def of BUILTIN_EFFECT_LIST) {
      const up = upgradeEffectV1(v1(def.id) as unknown as Record<string, unknown>);
      expect(up.ok, def.id).toBe(true);
      if (!up.ok) continue;
      expect(JSON.parse(JSON.stringify(dropUserUpdate(up.def))), def.id).toEqual(
        JSON.parse(JSON.stringify(withoutAccel(def))),
      );
    }
  });

  it('validateEffect reads v1 directly (SpawnFromDepth split, edge -> local.uv)', () => {
    const r = validateEffect(v1('pointcloud'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.effect.def.version).toBe(2);
    expect(r.effect.emitter.id).toBe('spawnRate');
    expect(r.effect.emitter.raw['trigger']).toBe('captureBurst');
    expect(r.effect.initialize[0]!.block.id).toBe('PositionFromDepth');
    expect(r.effect.locals.get('color.uv')).toEqual({ module: 'spawn', port: 'uv' });
  });

  it('v1 errors: edges between differently named ports; v2 errors pass through', () => {
    const renamed = v1('pointcloud');
    renamed.edges = [{ from: { node: 'spawn', port: 'depth' }, to: { node: 'color', port: 'uv' } }];
    expect(errorsOf(renamed)).toContainEqual(expect.stringMatching(/^v1: edges\[0\]: .*same name/));
    const bad = v1('pointcloud');
    bad.nodes.push({ id: 'x', block: 'Nope' });
    expect(errorsOf(bad)).toContainEqual('update.x.module: unknown module "Nope"');
    const noEdge = v1('pointcloud');
    noEdge.edges = []; // v2 passes data by name: local.uv is still found
    expect(errorsOf(noEdge)).toEqual([]);
  });
});
