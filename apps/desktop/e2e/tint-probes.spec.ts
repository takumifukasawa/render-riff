// T401: the Tint probe set through the real path (renderer -> main -> compiler utility process ->
// WASM naga, then Chromium's Tint via createShaderModule). Asserts that
//  (a) every reject produces an error on the right GLSL line (after the WGSL -> GLSL map),
//  (b) every documented workaround passes,
//  (c) the fixed input contract (bindings, library vertex shader, slot) builds a real pipeline.
// No rendering: shader modules and a pipeline only. Re-run after an Electron update:
// `npm run test:tint-probes -w @render-riff/desktop` (docs/references/tint-probes.md).
import { expect, test } from './fixtures';
import type { CompileResult } from '@render-riff/shader-compiler-wasm/types';
import { backmapWebGpuMessage } from '../src/renderer/src/live/wgsl-backmap';
import { errorLine, PROBES } from './tint-probes';
import {
  pairedCode,
  sdfMaterialFragmentId,
  texturedFragmentId,
} from '../src/shared/shader-variant';

interface GpuMessage {
  type: string;
  message: string;
  offset: number;
  length: number;
  lineNum: number;
  linePos: number;
}
interface Probed {
  compile: CompileResult;
  hostError: string | null;
  /** getCompilationInfo() messages of the module (empty when naga rejected first). */
  messages: GpuMessage[];
  /** Validation error text from the error scope around createShaderModule. */
  scopeError: string | null;
}

let revision = 1000;

test.describe.configure({ mode: 'serial' });

async function probe(
  page: import('@playwright/test').Page,
  fragmentId: string,
  code: string,
): Promise<Probed> {
  const rev = revision++;
  return page.evaluate(
    async ([id, src, r]) => {
      const res = await window.api!.compiler!.compile({
        sketchPath: 'tint-probes.riff',
        fragmentId: id,
        code: src,
        revision: r,
      });
      const out: Probed = {
        compile: res.result as never,
        hostError: res.hostError,
        messages: [],
        scopeError: null,
      };
      const wgsl = res.result?.wgsl;
      if (!wgsl) return out;
      const w = window as unknown as { __tintDevice?: GPUDevice };
      if (!w.__tintDevice) {
        const adapter = await navigator.gpu.requestAdapter();
        w.__tintDevice = await adapter!.requestDevice();
      }
      const device = w.__tintDevice;
      device.pushErrorScope('validation');
      const mod = device.createShaderModule({ code: wgsl });
      const info = await mod.getCompilationInfo();
      const err = await device.popErrorScope();
      out.messages = info.messages.map((m) => ({
        type: m.type,
        message: m.message,
        offset: m.offset,
        length: m.length,
        lineNum: m.lineNum,
        linePos: m.linePos,
      }));
      out.scopeError = err ? err.message : null;
      return out;
    },
    [fragmentId, code, rev] as const,
  );
}

/** 1-based line (in the user's GLSL) of the first error message, via the WGSL -> GLSL map. */
function glslErrorLine(p: Probed, fragmentId: string, glsl: string): number | null {
  const wgsl = p.compile.wgsl!;
  for (const m of p.messages) {
    if (m.type !== 'error') continue;
    const b = backmapWebGpuMessage(m, { wgsl, map: p.compile.map }, fragmentId);
    if (b.range) return glsl.slice(0, b.range.from).split('\n').length;
  }
  return null;
}

for (const pr of PROBES) {
  test(`${pr.expect}: ${pr.name}`, async ({ hook }) => {
    const p = await probe(hook.page, 'fragmentPass', pr.glsl);
    expect(p.hostError).toBeNull();
    const line = errorLine(pr.glsl);
    if (pr.expect === 'compiler-reject') {
      expect(p.compile.ok).toBe(false);
      const loc = p.compile.diagnostics[0]!.location!;
      expect(loc.fragmentId).toBe('fragmentPass');
      expect(pr.glsl.slice(0, loc.utf16.start).split('\n').length).toBe(line);
      return;
    }
    // naga accepts every other probe.
    expect(p.compile.diagnostics).toEqual([]);
    expect(p.compile.ok).toBe(true);
    if (pr.expect === 'tint-reject') {
      expect(
        p.messages.some((m) => m.type === 'error'),
        JSON.stringify(p.messages),
      ).toBe(true);
      expect(p.scopeError).not.toBeNull();
      expect(glslErrorLine(p, 'fragmentPass', pr.glsl)).toBe(line);
    } else {
      expect(
        p.messages.filter((m) => m.type === 'error'),
        JSON.stringify(p.messages),
      ).toEqual([]);
      expect(p.scopeError).toBeNull();
    }
  });
}

test('grade slot: a slot cannot hit the Tint errors (lint) and its WGSL builds a pipeline with the documented layout', async ({
  hook,
}) => {
  // Forbidden call: located error on its GLSL line, no WGSL.
  const bad =
    'vec3 grade(vec3 color, vec2 uv) {\n    float a = dFdx(uv.x);\n    return color * a;\n}\n';
  const rej = await probe(hook.page, 'grade', bad);
  expect(rej.compile.ok).toBe(false);
  const d = rej.compile.diagnostics[0]!;
  expect(d.stage).toBe('template');
  expect(d.location!.fragmentId).toBe('grade');
  expect(bad.slice(0, d.location!.utf16.start).split('\n').length).toBe(2);

  // Explicit-LOD helper inside a data-dependent branch: fine, because the helper is explicit-LOD.
  const ok =
    'vec3 grade(vec3 color, vec2 uv) {\n    if (uv.x > 0.5) color += rrPrevLod(uv, 0.0).rgb * rrParam(0);\n    return color * (1.0 + sin(time));\n}\n';
  const good = await probe(hook.page, 'grade', ok);
  expect(good.compile.diagnostics).toEqual([]);
  expect(good.messages.filter((m) => m.type === 'error')).toEqual([]);

  // Build a render pipeline from the fixed contract: library vertex shader + slot fragment.
  const built = await hook.page.evaluate(
    async ([wgsl, layoutSrc]) => {
      const l = JSON.parse(layoutSrc) as {
        bindGroup: number;
        frameBinding: number;
        prevBinding: number;
        captureBinding: number;
        depthBinding: number;
        samplerBinding: number;
        sceneBinding: number;
        vertexWgsl: string;
        vertexEntry: string;
        fragmentEntry: string;
      };
      const w = window as unknown as { __tintDevice: GPUDevice };
      const device = w.__tintDevice;
      device.pushErrorScope('validation');
      const F = GPUShaderStage.FRAGMENT;
      const tex = (binding: number, sampleType: GPUTextureSampleType): GPUBindGroupLayoutEntry => ({
        binding,
        visibility: F,
        texture: { sampleType },
      });
      const bgl = device.createBindGroupLayout({
        entries: [
          { binding: l.frameBinding, visibility: F, buffer: { type: 'uniform' } },
          tex(l.prevBinding, 'float'),
          tex(l.captureBinding, 'float'),
          tex(l.depthBinding, 'unfilterable-float'),
          { binding: l.samplerBinding, visibility: F, sampler: { type: 'filtering' } },
          tex(l.sceneBinding, 'float'),
        ],
      });
      const layout = device.createPipelineLayout({ bindGroupLayouts: [bgl] });
      const vs = device.createShaderModule({ code: l.vertexWgsl });
      const fs = device.createShaderModule({ code: wgsl });
      const pipeline = await device.createRenderPipelineAsync({
        layout,
        vertex: { module: vs, entryPoint: l.vertexEntry },
        fragment: {
          module: fs,
          entryPoint: l.fragmentEntry,
          targets: [{ format: 'rgba16float' }],
        },
      });
      const err = await device.popErrorScope();
      return { ok: pipeline !== null && !err, err: err?.message ?? null };
    },
    [good.compile.wgsl!, await layoutJson()] as const,
  );
  expect(built).toEqual({ ok: true, err: null });
});

/** The fragment template layout as the compiler reports it (loaded in Node, same WASM build). */
async function layoutJson(): Promise<string> {
  const { loadShaderCompiler } = await import('@render-riff/shader-compiler-wasm');
  return JSON.stringify(loadShaderCompiler().fragmentTemplateLayout());
}

test('M4A: the material variants pass Tint, with texture reads inside a loop and an if', async ({
  hook,
}) => {
  const map =
    '#define PI 3.0\nfloat hash(float x) { return x * PI; }\nfloat map(vec3 p) { return length(p) - 0.5 + 0.0 * hash(p.x); }\n';
  const material = `/* rr-material
{"textures": {"mask": {"doc": "Mask."}}} */
#define PI 3.14159
float hash(float x) { return fract(x * PI); }
Surface surface(Surface s) {
    for (int i = 0; i < 3; i++) {
        if (hash(vWorldPos.x + float(i)) > 0.5) {
            s.albedo *= tex_mask(vUv * float(i)).rgb + texLod_mask(vUv, log2(length(rrUvDx))).rgb;
            s.roughness *= texTri_mask(vObjectPos, vNormal).g;
        }
    }
    return s;
}
`;
  const plain = material.replace(/^.*\n.*\n/, '').replace(/^.*(tex_mask|texTri_mask).*\n/gm, '');
  const pair = sdfMaterialFragmentId('ball', 'wood');
  for (const [id, code, textured] of [
    ['map', map, false],
    [texturedFragmentId('map'), map, true],
    [texturedFragmentId('material.wood'), material, true],
    [pair, pairedCode(map, plain), false],
    [texturedFragmentId(pair), pairedCode(map, material), true],
  ] as const) {
    const p = await probe(hook.page, id, code);
    expect(p.hostError, id).toBeNull();
    expect(p.compile.diagnostics, id).toEqual([]);
    expect(p.messages, id).toEqual([]);
    expect(p.scopeError, id).toBeNull();
    expect(p.compile.wgsl!.includes('@group(3)'), id).toBe(textured);
  }
});
