import { describe, expect, it } from 'vitest';
import { generateLaneShaders } from './codegen';
import { POINT_CLOUD } from './effects/point-cloud';
import { BUILTIN_EFFECT_LIST } from './effects';
import { resolveEffect, type EffectDef } from './schema';

const gen = (def: EffectDef = POINT_CLOUD) => generateLaneShaders(resolveEffect(def));

describe('lane codegen', () => {
  it('spawn kernel: spawn then initialize blocks in order, wired by edges and param slots', () => {
    const e = resolveEffect(POINT_CLOUD);
    const s = generateLaneShaders(e).spawn;
    const iSpawn = s.indexOf('let n_spawn = blk_SpawnFromDepth(&pt, &ctx');
    const iReject = s.indexOf('if (!n_spawn.ok) { return; }');
    const iLife = s.indexOf('blk_SetLifetime(&pt, &ctx');
    const iColor = s.indexOf('blk_SetColorFromCapture(&pt, &ctx, n_spawn.uv');
    const iPop = s.indexOf('atomicSub(&counters.dead, 1u)');
    expect([iSpawn, iReject, iLife, iColor, iPop].every((i) => i > 0)).toBe(true);
    expect(iSpawn < iReject && iReject < iLife && iLife < iColor && iColor < iPop).toBe(true);
    const size = e.initialize.find((n) => n.id === 'size')!;
    expect(s).toContain(`blk_SetSize(&pt, &ctx, P(${size.slots['size']}u));`);
    // each block function once
    expect(s.match(/fn blk_SpawnFromDepth\(/g)).toHaveLength(1);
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

  it('update-stage blocks run in graph order before / after AgeAndKill', () => {
    const def = JSON.parse(JSON.stringify(POINT_CLOUD)) as EffectDef;
    def.nodes.splice(4, 0, { id: 'drag', block: 'Drag', params: { coefficient: 2 } });
    def.nodes.push({ id: 'turb', block: 'Turbulence' });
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
    const add = JSON.parse(JSON.stringify(POINT_CLOUD)) as EffectDef;
    add.nodes[5]!.params = { blend: 'additive' };
    expect(gen(add).output.blend).toBe('additive');
    const pt = JSON.parse(JSON.stringify(POINT_CLOUD)) as EffectDef;
    pt.nodes[5] = { id: 'out', block: 'OutputPoint' };
    expect(gen(pt).output).toEqual({ kind: 'point', blend: 'alpha', vertsPerParticle: 1 });
  });

  it('prepare caps the budget by the dead count; finalize publishes alive + draw args', () => {
    const g = gen();
    expect(g.prepare).toContain('let budget = min(lane.spawnRequest, dead);');
    expect(g.finalize).toContain('atomicStore(&counters.alive, n);');
    expect(g.finalize).toContain('args.drawInstances = n;');
  });
});
