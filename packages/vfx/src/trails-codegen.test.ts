import { describe, expect, it } from 'vitest';
import { BLOCKS } from './blocks';
import { generateLaneShaders } from './codegen';
import { TRAILS } from './effects/trails';
import { POINT_CLOUD } from './effects/point-cloud';
import { effectForLane, parseLaneConfig } from './lanes';
import { laneParamSchema } from './lane-params';
import { resolveEffect, validateEffect, type EffectDef } from './schema';
import { hasTrails, trailsConfig } from './trails-codegen';

const trails = () => resolveEffect(TRAILS);
const without = (id: string): EffectDef => ({
  ...TRAILS,
  initialize: TRAILS.initialize.filter((n) => n.id !== id),
  update: TRAILS.update.filter((n) => n.id !== id),
});

describe('Trails effect definition', () => {
  it('is valid graph data with the LiMixer initial values', () => {
    const e = trails();
    expect(e.def.capacity).toBe(1024);
    expect(e.emitter.raw).toMatchObject({ trigger: 'rate', rate: 200_000 });
    expect(e.initialize[0]!.raw).toMatchObject({ includeHuman: true });
    expect(e.update.find((n) => n.id === 'drag')!.raw['coefficient']).toBe(6);
    const t = e.update.find((n) => n.id === 'turb')!.raw;
    expect(t).toMatchObject({ frequency: 1.5, strength: 0.1 });
    expect(e.update.find((n) => n.id === 'emit')!.raw['rate']).toBe(60);
    expect(e.render.raw).toMatchObject({
      blend: 'additive',
      stripCount: 512,
      points: 32,
      pointLife: 0.15,
      widthStart: 0.025,
      widthEnd: 0.01,
    });
    const life = e.initialize.find((n) => n.id === 'life')!.raw;
    expect(((life['min'] as number) + (life['max'] as number)) / 2).toBeCloseTo(1.4);
    expect(trailsConfig(e)).toEqual({ stripCount: 512, points: 32, eventCapacity: 16384 });
  });

  it('is registered as a builtin lane, accepted by the lane config, and starts off', () => {
    const r = parseLaneConfig({ version: 2, lanes: [{ effect: 'trails', params: {} }] });
    expect(r.ok).toBe(true);
    const schema = laneParamSchema(effectForLane({ effect: 'trails', params: {} }));
    const decls = new Map(schema.params.map((p) => [p.id, p]));
    expect(decls.get('throttle')).toMatchObject({ default: 0, midi: true });
    expect(decls.has('emit.rate')).toBe(true);
    expect(decls.has('out.pointLife')).toBe(true);
    expect(decls.has('out.widthStart')).toBe(true);
    expect(decls.has('out.stripCount')).toBe(false); // codegen params stay effect data
    expect(decls.has('out.blend')).toBe(false);
  });

  it('rejects inconsistent strip graphs', () => {
    const miss = (id: string) => {
      const r = validateEffect(without(id));
      expect(r.ok).toBe(false);
      return r.ok ? [] : r.errors.join(' | ');
    };
    expect(miss('strip')).toMatch(/AllocStrip/);
    expect(miss('emit')).toMatch(/EmitTrailEvents/);
    const noOut = validateEffect({
      ...TRAILS,
      render: [{ id: 'out', module: 'OutputQuad' }],
    });
    expect(noOut.ok).toBe(false);
    const order = validateEffect({
      ...TRAILS,
      initialize: [
        TRAILS.initialize[0]!,
        TRAILS.initialize.find((n) => n.id === 'strip')!,
        ...TRAILS.initialize.filter((n) => n.id !== 'spawn' && n.id !== 'strip'),
      ],
    });
    expect(order.ok).toBe(false);
    if (!order.ok) expect(order.errors.join()).toMatch(/last initialize/);
  });

  it('PointCloud is untouched by the extension', () => {
    const pc = resolveEffect(POINT_CLOUD);
    expect(hasTrails(pc)).toBe(false);
    const s = generateLaneShaders(pc);
    expect(s.trails).toBeNull();
    expect(s.output.kind).toBe('quad');
    expect(s.post).not.toContain('evW');
    expect(s.spawn).not.toContain('stripState');
  });
});

describe('Trails WGSL generation', () => {
  const s = generateLaneShaders(trails());

  it('post emits into the write buffer and marks the strip of a dying head', () => {
    expect(s.post).toContain('@group(1) @binding(0) var<storage, read_write> evW: EvBuf');
    expect(s.post).toContain('blk_EmitTrailEvents(&pt, &ctx, P(');
    expect(s.post).toContain('STRIP_JUST_DIED');
    // the kill marking comes before the dead-stack push
    expect(s.post.indexOf('STRIP_JUST_DIED')).toBeLessThan(
      s.post.indexOf('atomicAdd(&counters.dead'),
    );
  });

  it('spawn allocates after every other initialize block and rejects when no strip is left', () => {
    expect(s.spawn).toContain('@group(1) @binding(2) var<storage, read_write> stripState');
    const calls = [...s.spawn.matchAll(/blk_(\w+)\(&pt/g)].map((m) => m[1]);
    expect(calls[calls.length - 1]).toBe('AllocStrip');
    expect(s.spawn).toContain('if (!n_strip.ok) { return; }');
  });

  it('the extension kernels exist and the output is a strip draw (no indirect args)', () => {
    expect(s.output).toEqual({ kind: 'strip', blend: 'additive', vertsPerParticle: 0 });
    expect(s.trails!.vertsPerStrip).toBe(31 * 6);
    expect(s.trails!.evPrepare).toContain('args.cX');
    expect(s.trails!.consume).toContain('stripPoints[s * TRAIL_POINTS + seq % TRAIL_POINTS] = e');
    expect(s.trails!.sweep).toContain('atomicAdd(&stripState.free, 1u)');
    expect(s.trails!.render).toContain('read> stripPoints');
    expect(s.trails!.render).not.toContain('atomicLoad'); // read-only storage: no atomics
  });

  it('every effect block that needs the extension is flagged, base blocks are not', () => {
    const flagged = [...BLOCKS.values()].filter((b) => b.ext === 'trails').map((b) => b.id);
    expect(flagged.sort()).toEqual(['AllocStrip', 'EmitTrailEvents', 'OutputStrip']);
  });
});
