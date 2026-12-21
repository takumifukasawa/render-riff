// G-S1 spike (decision 0043 "G-S1 result"): the spliced post kernel is valid WGSL, the call sits
// between the two built-in Drag calls, and the wasm compile times the decision quotes.
import { describe, expect, it } from 'vitest';
import { loadShaderCompiler } from '@render-riff/shader-compiler-wasm';
import { generateLaneShaders } from '../codegen';
import {
  GS1_CURL_GLSL,
  gs1SplicedPostKernel,
  resolveGs1SpikeEffect,
  spliceCustomModule,
} from './gs1-custom-module';

const sc = loadShaderCompiler();
const compileModule = (id: string, src: string) => {
  const r = sc.compileVfxModuleSpike!(id, src);
  if (!r.ok || !r.wgsl) throw new Error(JSON.stringify(r.diagnostics));
  return { wgsl: r.wgsl, entry: r.entry, params: r.params };
};

describe('G-S1 custom module splice (option c)', () => {
  it('puts the module call between drag1 and drag2 and the kernel validates', () => {
    const eff = resolveGs1SpikeEffect();
    const { post, base, strengthSlot } = gs1SplicedPostKernel(
      eff,
      compileModule('curl', GS1_CURL_GLSL),
    );
    expect(sc.validateWgsl(base).ok).toBe(true);
    const v = sc.validateWgsl(post);
    expect(v.message).toBeNull();
    const body = post.slice(post.indexOf('@compute @workgroup_size(64) fn main('));
    const d1 = body.indexOf(`blk_Drag(&pt, &ctx, P(${eff.update[0]!.slots['coefficient']}u))`);
    const call = body.indexOf(`vm_curl_module(&pt, lane.time, lane.dt, P(${strengthSlot}u))`);
    const d2 = body.indexOf(`blk_Drag(&pt, &ctx, P(${eff.update[1]!.slots['coefficient']}u))`);
    expect(d1).toBeGreaterThan(0);
    expect(call).toBeGreaterThan(d1);
    expect(d2).toBeGreaterThan(call);
  });

  it('two modules with the same helper names do not clash', () => {
    const eff = resolveGs1SpikeEffect();
    const base = generateLaneShaders(eff).post;
    const a = compileModule('a', GS1_CURL_GLSL);
    const b = compileModule('b', GS1_CURL_GLSL);
    const one = spliceCustomModule(base, eff, 'drag1', { ...a, paramSlots: [60] });
    const two = spliceCustomModule(one, eff, 'drag2', { ...b, paramSlots: [61] });
    expect(sc.validateWgsl(two).message).toBeNull();
  });

  it('refuses to splice after a kill block', () => {
    const eff = resolveGs1SpikeEffect();
    const m = { wgsl: '', entry: 'x', paramSlots: [] };
    expect(() => spliceCustomModule(generateLaneShaders(eff).post, eff, 'age', m)).toThrow(
      /plain block/,
    );
  });

  it('wasm compile times (printed for the decision; loose bound only)', () => {
    const time = (f: () => void, n = 30) => {
      f();
      const t = performance.now();
      for (let i = 0; i < n; i++) f();
      return (performance.now() - t) / n;
    };
    const eff = resolveGs1SpikeEffect();
    const post = gs1SplicedPostKernel(eff, compileModule('curl', GS1_CURL_GLSL)).post;
    const moduleMs = time(() => compileModule('curl', GS1_CURL_GLSL));
    const updateTemplateMs = time(() =>
      sc.compile(eff.def.userUpdate.source, { template: 'vfxUpdate' }),
    );
    const validatePostMs = time(() => sc.validateWgsl(post));
    const spliceMs = time(() => gs1SplicedPostKernel(eff, compileModule('curl', GS1_CURL_GLSL)));
    console.log(
      `[gs1] wasm: module (c) ${moduleMs.toFixed(3)} ms | today's update template (a) ${updateTemplateMs.toFixed(3)} ms | ` +
        `naga parse+validate of the whole spliced post kernel (${post.length} B WGSL, ~(b) lower bound) ${validatePostMs.toFixed(3)} ms | ` +
        `codegen + module + splice ${spliceMs.toFixed(3)} ms`,
    );
    expect(moduleMs).toBeLessThan(100);
  });
});
