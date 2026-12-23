// VI4: OutputFreePoint = the free particles' own draw (free/render.ts) as an ordinary render
// module, so a copy of `freeParticles` looks like the original.
import { srgbToLinear } from '@render-riff/gpu-pass';
import { describe, expect, it } from 'vitest';
import { loadShaderCompiler } from '@render-riff/shader-compiler-wasm';
import { BLOCKS } from './blocks';
import { generateLaneShaders } from './codegen';
import { FREE_PARTICLES_VFX } from './effects/free-particles';
import { POINT_CLOUD } from './effects/point-cloud';
import { freeRenderWgsl } from './free/render';
import { FREE_COLOR, FREE_WORLD_DEFAULTS } from './free/world';
import { laneParamSchema } from './lane-params';
import { keepParticlesLane } from './lane-swap';
import { resolveEffect, type EffectDef, type EffectModule } from './schema';

const withRender = (params?: EffectModule['params'], module = 'OutputFreePoint'): EffectDef => ({
  ...structuredClone(POINT_CLOUD),
  render: [{ id: 'out', module, ...(params ? { params } : {}) }],
});

describe('OutputFreePoint', () => {
  const block = BLOCKS.get('OutputFreePoint')!;
  const defaults = () => Object.fromEntries(block.params.map((p) => [p.name, p.default]));

  it('defaults = the size, opacity and (linearised) colours of the free-particles draw', () => {
    expect(block.stage).toBe('render');
    const [sr, sg, sb] = FREE_COLOR.slowSrgb.map(srgbToLinear);
    const [fr, fg, fb] = FREE_COLOR.fastSrgb.map(srgbToLinear);
    expect(defaults()).toEqual({
      pointSize: FREE_WORLD_DEFAULTS.pointSize,
      opacity: FREE_WORLD_DEFAULTS.opacity,
      emissive: 1,
      slowR: sr,
      slowG: sg,
      slowB: sb,
      fastR: fr,
      fastG: fg,
      fastB: fb,
    });
    // slow = blue, fast = orange
    expect(sb! > sg! && sg! > sr!).toBe(true);
    expect(fr! > fg! && fg! > fb!).toBe(true);
  });

  it('every param is live (vfx.<lane> out.*)', () => {
    const e = resolveEffect(withRender({ slowR: 2 }));
    const ids = laneParamSchema(e, 'x').params.map((p) => p.id);
    for (const p of block.params) expect(ids).toContain(`out.${p.name}`);
    expect(laneParamSchema(e, 'x').get('out.fastG')).toMatchObject({
      type: 'float',
      group: 'out',
      color: { name: 'fast', channel: 'g' },
    });
    expect(e.paramValues[e.render.slots['slowR']!]).toBe(2);
  });

  it('draws additive px quads coloured by speed, valid WGSL, same constants as the free draw', () => {
    const e = resolveEffect(withRender());
    const s = generateLaneShaders(e);
    expect(s.output).toEqual({ kind: 'quad', blend: 'additive', vertsPerParticle: 6 });
    expect(s.renderLit).toBeNull();
    const P = (n: string) => `P(${e.render.slots[n]}u)`;
    const v3 = (n: string) => `vec3f(${['R', 'G', 'B'].map((c) => P(n + c)).join(', ')})`;
    const speed = `clamp(length(pt.velocity.xyz) * ${FREE_COLOR.speedScale}, 0.0, 1.0)`;
    expect(s.render).toContain(speed);
    expect(s.render).toContain(`mix(${v3('slow')}, ${v3('fast')}, speed)`);
    expect(s.render).toContain(
      `rgb * ${FREE_COLOR.weight} * ${P('opacity')} * ${P('emissive')} * pt.color.rgb`,
    );
    expect(s.render).toContain(P('pointSize'));
    expect(loadShaderCompiler().validateWgsl(s.render).message).toBeNull();
    const free = freeRenderWgsl();
    expect(free).toContain(`* ${FREE_COLOR.speedScale}, 0.0, 1.0)`);
    expect(free).toContain(`rgb * ${FREE_COLOR.weight}`);
    expect(free).toContain('srgbToLinear(vec3<f32>(0.15, 0.45, 1.0))');
    expect(free).toContain('srgbToLinear(vec3<f32>(1.0, 0.55, 0.2))');
  });

  it('Throttle thins by slot: only slots below round(capacity x throttle^2) are drawn', () => {
    const vs = generateLaneShaders(resolveEffect(withRender())).render.split('fn vs(')[1]!;
    // the slot number, not the place in the alive list (which changes every step)
    expect(vs).toContain('let slot = aliveList[ii];');
    // the rule of freeDrawCount (free/world.ts): Math.round(count * t * t), t = 0..1
    expect(vs).toContain(
      'let drawn = u32(floor(f32(lane.capacity) * lane.throttle * lane.throttle + 0.5));',
    );
    expect(vs).toMatch(/if \(slot >= drawn\) \{[^}]*return o;\s*\}/);
    expect(vs.indexOf('slot >= drawn')).toBeLessThan(vs.indexOf('particles[slot]'));
  });

  it('no other render module reads the throttle', () => {
    for (const m of ['OutputPoint', 'OutputQuad', 'OutputMesh'])
      expect(
        generateLaneShaders(resolveEffect(withRender(undefined, m))).render.split('@vertex')[1],
      ).not.toContain('lane.throttle');
  });

  it('the shipped freeParticles effect uses it as `out`; colour edits keep the particles', () => {
    expect(FREE_PARTICLES_VFX.render).toEqual([{ id: 'out', module: 'OutputFreePoint' }]);
    const a = resolveEffect(withRender());
    expect(keepParticlesLane(a, resolveEffect(withRender({ slowB: 0, pointSize: 8 })))).toEqual({
      keep: true,
    });
    // another render module is another render kind, as for the other modules (0043)
    expect(keepParticlesLane(resolveEffect(withRender(undefined, 'OutputPoint')), a)).toEqual({
      keep: false,
      reason: 'render OutputPoint -> OutputFreePoint',
    });
  });
});
