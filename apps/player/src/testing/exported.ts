/**
 * Tests: an export without the app. `exportedTable` = `shaders.json` as the app writes it after the
 * output compiled `requests` (the real compiler -> the output's record -> JSON); `exportedFolder` =
 * the player's preload stand-ins over a folder of `files`, its table compiler and what they said.
 */
import { loadShaderCompiler } from '@render-riff/shader-compiler-wasm';
import {
  createCompileRecord,
  recordingCompile,
  shaderTableOf,
} from '../../../desktop/src/renderer/src/host/engine-service/compile-record';
import type { CompileRequest } from '../../../desktop/src/shared/compiler-protocol';
import { createCompileService } from '../../../desktop/src/utility/compile-service';
import { createTableCompiler, parseShaderTable, type ShaderTable } from '../shader-compiler';
import { createWebParts } from '../web-parts';

export async function exportedTable(requests: readonly CompileRequest[]): Promise<ShaderTable> {
  const service = createCompileService(() => loadShaderCompiler());
  const rec = createCompileRecord();
  const compile = recordingCompile(rec, async (r) => {
    const m = service.handle({ id: 1, fragmentId: r.fragmentId, code: r.code });
    if (m.type !== 'result') throw new Error(JSON.stringify(m));
    return {
      sketchPath: r.sketchPath,
      fragmentId: r.fragmentId,
      revision: r.revision,
      result: m.result,
      hostError: null,
      timing: { convertMs: 0, utilityRoundTripMs: 0, ipcRoundTripMs: 0 },
      wasmLoads: 1,
    };
  });
  for (const r of requests) {
    const res = await compile(r);
    const problem = res.result?.diagnostics[0];
    if (problem) throw new Error(`${r.fragmentId}: ${problem.message}`);
  }
  return parseShaderTable(JSON.parse(JSON.stringify(await shaderTableOf(rec))))!;
}

/** `files`: path in the export -> text. */
export function exportedFolder(files: Readonly<Record<string, string>>, table: ShaderTable) {
  const missing: string[] = [];
  const parts = createWebParts(
    './',
    {
      scene: 'main',
      files: Object.keys(files).map((path) => ({ path, kind: 'glsl', hash: 'h', bytes: 1 })),
      resolution: '1080p',
      limits: {},
      functionFiles: {},
      scripts: [],
      fallback: null,
    },
    async (url) => {
      const text = files[url.replace('./', '')];
      return {
        ok: text !== undefined,
        status: text === undefined ? 404 : 200,
        text: async () => text!,
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    },
  );
  const compiler = createTableCompiler(table, (m) => missing.push(m.shader));
  return { parts, compiler, missing };
}

export const fakeDevice = {
  pushErrorScope: () => {},
  popErrorScope: async () => null,
  createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }),
  createBindGroupLayout: () => ({}),
  createPipelineLayout: () => ({}),
  createSampler: () => ({}),
  createTexture: () => ({ createView: () => ({}) }),
  createRenderPipelineAsync: async () => ({}),
} as unknown as GPUDevice;
