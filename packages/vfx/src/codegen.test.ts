import { g2aUndo } from './__fixtures__/g2a';
import { vi3Undo } from './__fixtures__/vi3';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { generateLaneShaders } from './codegen';
import { POINT_CLOUD } from './effects/point-cloud';
import { BUILTIN_EFFECT_LIST } from './effects';
import { effectModules, resolveEffect, type EffectDef, type ResolvedEffect } from './schema';

const gen = (def: EffectDef = POINT_CLOUD) => generateLaneShaders(resolveEffect(def));
const clone = (d: EffectDef): EffectDef => JSON.parse(JSON.stringify(d)) as EffectDef;

/** Every string of the generated shaders with `P(<slot>u)` replaced by `P(<module>.<param>)`. */
function bySlotName(e: ResolvedEffect, v: unknown): unknown {
  const ids = new Map<number, string>();
  for (const m of effectModules(e))
    for (const [k, s] of Object.entries(m.slots)) ids.set(s, `${m.id}.${k}`);
  const norm = (x: unknown): unknown =>
    typeof x === 'string'
      ? x.replace(/P\((\d+)u\)/g, (_, k: string) => `P(${ids.get(Number(k))})`)
      : x && typeof x === 'object'
        ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, norm(y)]))
        : x;
  return norm(v);
}

/**
 * The known G0b changes applied to the pre-G0b output (fixture written at fc62e93 by the same
 * normalisation): SpawnFromDepth became PositionFromDepth without the emitter params
 * (trigger / rate / burstCount moved to the CPU SpawnRate module).
 */
function g0bRewrite(v: unknown): unknown {
  if (typeof v === 'string')
    return v
      .replaceAll('trigger: f32, rate: f32, burstCount: f32, ', '')
      .replaceAll('P(spawn.trigger), P(spawn.rate), P(spawn.burstCount), ', '')
      .replaceAll('SpawnFromDepth', 'PositionFromDepth');
  if (v && typeof v === 'object')
    return Object.fromEntries(Object.entries(v).map(([k, y]) => [k, g0bRewrite(y)]));
  return v;
}

describe('lane codegen', () => {
  it('G0b: the 4 built-in effects generate the same WGSL as before G0b (slots compared by param id)', () => {
    for (const def of BUILTIN_EFFECT_LIST) {
      const before = JSON.parse(
        readFileSync(`${__dirname}/__fixtures__/g0b-before/${def.id}.json`, 'utf8'),
      ) as unknown;
      const e = resolveEffect(def);
      const now = JSON.parse(JSON.stringify(bySlotName(e, generateLaneShaders(e)))) as unknown;
      expect(g2aUndo(vi3Undo(now)), def.id).toEqual(g2aUndo(g0bRewrite(before)));
    }
  });

  it('spawn kernel: initialize modules in order, local.uv from the position source, param slots', () => {
    const e = resolveEffect(POINT_CLOUD);
    const s = generateLaneShaders(e).spawn;
    const iSpawn = s.indexOf('let n_spawn = blk_PositionFromDepth(&pt, &ctx');
    const iReject = s.indexOf('if (!n_spawn.ok) { return; }');
    const iLife = s.indexOf('blk_SetLifetime(&pt, &ctx');
    const iColor = s.indexOf('blk_SetColorFromCapture(&pt, &ctx, n_spawn.uv');
    const iPop = s.indexOf('atomicSub(&counters.dead, 1u)');
    expect([iSpawn, iReject, iLife, iColor, iPop].every((i) => i > 0)).toBe(true);
    expect(iSpawn < iReject && iReject < iLife && iLife < iColor && iColor < iPop).toBe(true);
    const size = e.initialize.find((n) => n.id === 'size')!;
    expect(s).toContain(`blk_SetSize(&pt, &ctx, P(${size.slots['size']}u));`);
    // each block function once
    expect(s.match(/fn blk_PositionFromDepth\(/g)).toHaveLength(1);
  });

  it('post kernel: kills push to the dead stack, survivors to aliveNext', () => {
    const p = gen().post;
    expect(p).toContain('if (!blk_AgeAndKill(&pt, &ctx)) {');
    expect(p).toContain('let d = atomicAdd(&counters.dead, 1u);');
    expect(p).toContain('aliveNext[a] = slot;');
  });

  it('R416: post kills a non-finite / out-of-bound particle (counted) or every one on reset, before the blocks', () => {
    for (const def of BUILTIN_EFFECT_LIST) {
      const p = gen(def).post;
      const check = p.indexOf(
        'if (vfxReset || vfxNeedsReseed(pt.position.xyz, pt.velocity.xyz)) {',
      );
      expect(check, def.id).toBeGreaterThan(0);
      // G2a: the integration of the removed update kernel (p += v * dt, same f32 order as its
      // `pos.xyz + v * deltaTime`) still runs before the check, so the reseed timing is unchanged
      const integrate = p.indexOf(
        'pt.position = vec4f(pt.position.xyz + pt.velocity.xyz * lane.dt, pt.position.w);',
      );
      expect(integrate, def.id).toBeGreaterThan(p.indexOf('fn main('));
      expect(integrate, def.id).toBeLessThan(check);
      expect(p).toContain(`let vfxReset = (lane.flags & LANE_RESET) != 0u;`);
      expect(p).toContain('if (!vfxReset) { atomicAdd(&counters.reseeded, 1u); }');
      // the kill path after the check pushes the slot to the dead stack and returns
      const kill = p.indexOf('let d = atomicAdd(&counters.dead, 1u);', check);
      expect(kill, def.id).toBeGreaterThan(check);
      const firstBlock = p.indexOf('blk_', p.indexOf('fn main('));
      expect(check, def.id).toBeLessThan(firstBlock);
      expect(p).toContain('vec3u(147u)'); // 127 + 20: |x| >= 2^20 m
    }
  });

  it('update modules run in stack order before / after AgeAndKill', () => {
    const def = clone(POINT_CLOUD);
    def.update.unshift({ id: 'drag', module: 'Drag', params: { coefficient: 2 } });
    def.update.push({ id: 'turb', module: 'Turbulence' });
    const p = gen(def).post;
    const a = p.indexOf('blk_Drag(&pt');
    const b = p.indexOf('blk_AgeAndKill(&pt');
    const c = p.indexOf('blk_Turbulence(&pt');
    expect(a > 0 && a < b && b < c).toBe(true);
  });

  it('output: quad (6 verts, blend from params) or point (1 vert)', () => {
    const q = gen();
    expect(q.output).toEqual({ kind: 'quad', blend: 'alpha', vertsPerParticle: 6 });
    expect(q.render).toContain('@vertex fn vs(@builtin(vertex_index) vi: u32');
    const add = clone(POINT_CLOUD);
    add.render[0]!.params = { blend: 'additive' };
    expect(gen(add).output.blend).toBe('additive');
    const pt = clone(POINT_CLOUD);
    pt.render[0] = { id: 'out', module: 'OutputPoint' };
    expect(gen(pt).output).toEqual({ kind: 'point', blend: 'alpha', vertsPerParticle: 1 });
  });

  it('prepare caps the budget by the dead count; finalize publishes alive + draw args', () => {
    const g = gen();
    expect(g.prepare).toContain('let budget = min(lane.spawnRequest, dead);');
    expect(g.finalize).toContain('atomicStore(&counters.alive, n);');
    expect(g.finalize).toContain('args.drawInstances = n;');
  });
});
