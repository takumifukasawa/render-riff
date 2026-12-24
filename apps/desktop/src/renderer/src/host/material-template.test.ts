// M2F: the text New Shader writes in materials/ (main/project-files-ipc.ts) compiles as a material
// shader, and what its comment says holds. Real shader compiler.
import { existsSync } from 'node:fs';
import { DEFAULT_SURFACE_GLSL } from '@render-riff/features';
import { loadShaderCompiler, wasmEntryPath } from '@render-riff/shader-compiler-wasm';
import { beforeAll, expect, it } from 'vitest';
import { compileOptionsFor } from '../../../shared/compiler-protocol';
import { materialFunctionId } from '../functions/function-table';

let sc: ReturnType<typeof loadShaderCompiler>;
beforeAll(() => {
  if (!existsSync(wasmEntryPath)) throw new Error('build the wasm first: npm run build:wasm');
  sc = loadShaderCompiler(wasmEntryPath);
});

const compile = (code: string) =>
  sc.compile(code, compileOptionsFor(materialFunctionId('new-shader.glsl')));
const withBody = (line: string) =>
  DEFAULT_SURFACE_GLSL.replace('return s;', `${line}\n    return s;`);

it('compiles, without params', () => {
  expect(compile(DEFAULT_SURFACE_GLSL)).toMatchObject({ ok: true, material: { params: [] } });
});

it('sees every name its comment gives, and declares a param in an rr-material comment', () => {
  const visible = [
    ...['s.albedo.x', 's.roughness', 's.metallic', 's.emissive.x', 's.normal.x'],
    ...['vWorldPos.x', 'vObjectPos.x', 'vNormal.x', 'vColor.x', 'time', 'deltaTime'],
    ...['timelineTime', 'timelineDeltaTime', 'resolution.x', 'rrMidi(0)', 'rrAudio(0)', 'own'],
  ];
  const declared =
    '/* rr-material\n{"params": {"own": {"type": "float", "default": 1, "doc": ""}}}\n*/';
  const body = withBody(`s.emissive = vec3(${visible.join(' + ')});`);
  const r = compile(`${declared}\n${body.replace('Surface s)', 'Surface s, float own)')}`);
  expect(r).toMatchObject({ ok: true, material: { params: [{ name: 'own' }] } });
});

it('refuses derivatives and texture()', () => {
  for (const call of ['dFdx(vObjectPos.x)', 'texture(tex, vec2(0.0)).x'])
    expect(compile(withBody(`s.roughness = ${call};`)).ok).toBe(false);
});
