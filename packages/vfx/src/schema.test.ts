import { describe, expect, it } from 'vitest';
import { POINT_CLOUD } from './effects/point-cloud';
import { VFX_PARAM_SLOTS, validateEffect, type EffectDef } from './schema';

const clone = (): EffectDef => JSON.parse(JSON.stringify(POINT_CLOUD)) as EffectDef;
const errorsOf = (v: unknown): string[] => {
  const r = validateEffect(v);
  return r.ok ? [] : r.errors;
};

describe('effect schema (v1)', () => {
  it('accepts PointCloud and survives a JSON round trip', () => {
    const r = validateEffect(JSON.parse(JSON.stringify(POINT_CLOUD)));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.effect.spawn.id).toBe('spawn');
    expect(r.effect.initialize.map((n) => n.id)).toEqual(['life', 'size', 'color']);
    expect(r.effect.update.map((n) => n.id)).toEqual(['age']);
    expect(r.effect.output.block.id).toBe('OutputQuad');
    expect(r.effect.inputs.get('color.uv')).toEqual({ node: 'spawn', port: 'uv' });
  });

  it('fills defaults, converts to f32 and assigns slots', () => {
    const r = validateEffect(POINT_CLOUD);
    if (!r.ok) throw new Error(r.errors.join());
    const s = r.effect.spawn;
    expect(s.raw['rate']).toBe(10000); // default
    expect(s.values['includeHuman']).toBe(1);
    expect(s.values['includeNonHuman']).toBe(0);
    expect(s.values['sampling']).toBe(0); // enum index of 'grid'
    expect(r.effect.paramValues[s.slots['gridCols']!]).toBe(320);
    expect(r.effect.paramValues).toHaveLength(VFX_PARAM_SLOTS);
    const size = r.effect.initialize.find((n) => n.id === 'size')!;
    expect(r.effect.paramValues[size.slots['size']!]).toBeCloseTo(0.004);
  });

  it('rejects wrong version / schema / capacity / ids', () => {
    expect(errorsOf({ ...clone(), version: 2 })).toContainEqual(expect.stringMatching(/^version/));
    expect(errorsOf({ ...clone(), schema: 'x' })).toContainEqual(expect.stringMatching(/^schema/));
    expect(errorsOf({ ...clone(), capacity: 0 })).toContainEqual(
      expect.stringMatching(/^capacity/),
    );
    expect(errorsOf({ ...clone(), capacity: 1.5 })).toContainEqual(
      expect.stringMatching(/^capacity/),
    );
    expect(errorsOf({ ...clone(), id: '1bad' })).toContainEqual(expect.stringMatching(/^id/));
    expect(errorsOf({ ...clone(), update: { source: '' } })).toContainEqual(
      expect.stringMatching(/^update.source/),
    );
    expect(errorsOf(null)).toEqual(['effect: expected an object']);
  });

  it('rejects unknown blocks, unknown params and out-of-range / mistyped values', () => {
    const e = clone();
    e.nodes.push({ id: 'x', block: 'Nope' });
    expect(errorsOf(e)).toContainEqual(expect.stringMatching(/unknown block "Nope"/));
    const p = clone();
    p.nodes[0]!.params = { minConfidence: 3, includeHuman: 'yes', sampling: 'hex', bogus: 1 };
    const errs = errorsOf(p);
    expect(errs).toContainEqual(expect.stringMatching(/minConfidence: 3 is out of range/));
    expect(errs).toContainEqual(expect.stringMatching(/includeHuman: expected a boolean/));
    expect(errs).toContainEqual(expect.stringMatching(/sampling: expected one of grid \| random/));
    expect(errs).toContainEqual(expect.stringMatching(/has no param "bogus"/));
    const i = clone();
    i.nodes[0]!.params = { gridCols: 32.5 };
    expect(errorsOf(i)).toContainEqual(expect.stringMatching(/expected an integer/));
  });

  it('enforces stage cardinality and duplicate ids', () => {
    const noSpawn = clone();
    noSpawn.nodes = noSpawn.nodes.filter((n) => n.block !== 'SpawnFromDepth');
    noSpawn.edges = [];
    expect(errorsOf(noSpawn)).toContainEqual('nodes: exactly one spawn node is required');
    const twoOut = clone();
    twoOut.nodes.push({ id: 'out2', block: 'OutputPoint' });
    expect(errorsOf(twoOut)).toContainEqual('nodes: exactly one output node is required');
    const noKill = clone();
    noKill.nodes = noKill.nodes.filter((n) => n.block !== 'AgeAndKill');
    expect(errorsOf(noKill)).toContainEqual(expect.stringMatching(/AgeAndKill/));
    const dup = clone();
    dup.nodes.push({ id: 'life', block: 'SetColor' });
    expect(errorsOf(dup)).toContainEqual(expect.stringMatching(/duplicate node id "life"/));
  });

  it('type-checks edges and requires connected inputs', () => {
    const unconnected = clone();
    unconnected.edges = [];
    expect(errorsOf(unconnected)).toContainEqual('nodes.color: input "uv" must be connected');
    const mismatch = clone();
    mismatch.edges = [
      { from: { node: 'spawn', port: 'depth' }, to: { node: 'color', port: 'uv' } },
    ];
    expect(errorsOf(mismatch)).toContainEqual(expect.stringMatching(/type mismatch float -> vec2/));
    const badPort = clone();
    badPort.edges.push({
      from: { node: 'spawn', port: 'nope' },
      to: { node: 'size', port: 'size' },
    });
    expect(errorsOf(badPort)).toContainEqual(expect.stringMatching(/has no output nope/));
    const twice = clone();
    twice.edges.push({ from: { node: 'spawn', port: 'uv' }, to: { node: 'color', port: 'uv' } });
    expect(errorsOf(twice)).toContainEqual(expect.stringMatching(/already connected/));
    const crossKernel = clone();
    crossKernel.nodes.push({ id: 'drag', block: 'Drag' });
    crossKernel.edges.push({
      from: { node: 'spawn', port: 'depth' },
      to: { node: 'size', port: 'size' },
    });
    expect(errorsOf(crossKernel)).toEqual([]); // spawn -> initialize is one kernel
  });

  it('a param named like an input feeds it when unconnected (SetSize.size)', () => {
    const r = validateEffect(POINT_CLOUD);
    expect(r.ok).toBe(true);
  });
});
