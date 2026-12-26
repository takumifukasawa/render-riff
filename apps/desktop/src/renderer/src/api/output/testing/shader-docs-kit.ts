/** Tests of the document methods (`post.*`, `material.*`): a folder in memory, a GPU that takes everything. */
import {
  compileCallFor,
  type compileOptionsFor,
  type CompileRequest,
  type CompileResponse,
} from '../../../../../shared/compiler-protocol';
import type { SketchApi } from '../../../../../shared/preload-api';
import type { CompileResult } from '@render-riff/shader-compiler-wasm/types';
import { dispatchApiCall, type ApiHandlerRegistry } from 'app-mcp-bridge/window';

export const fakeDevice = () =>
  ({
    pushErrorScope: () => {},
    popErrorScope: async () => null,
    createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createSampler: () => ({}),
    createTexture: () => ({ createView: () => ({}) }),
    createRenderPipelineAsync: async () => ({}),
    createBuffer: () => ({}),
    createBindGroup: () => ({}),
    queue: { writeTexture: () => {}, writeBuffer: () => {} },
  }) as unknown as GPUDevice;

/** The GPU constants the pipelines read (`vi.stubGlobal` each). */
export const GPU_GLOBALS = {
  GPUShaderStage: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 },
  GPUBufferUsage: { VERTEX: 32, COPY_DST: 8, UNIFORM: 64, STORAGE: 128 },
  GPUTextureUsage: { COPY_DST: 2, TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16 },
};

export function createDocDisk(files: Record<string, string>) {
  const disk = new Map(Object.entries(files));
  /** `edit` is called inside `replace` before it compares, `after` when it has written: edits from outside at the worst moment. */
  const race: { edit: (() => void) | null; after?: () => void } = { edit: null };
  /** Files `load` fails for. */
  const unreadable = new Set<string>();
  const sketch: SketchApi = {
    list: async () => [...disk.keys()].sort(),
    load: async (_dir, file) => {
      if (unreadable.has(file!)) throw new Error('too large');
      const t = disk.get(file!);
      if (t === undefined) throw new Error('ENOENT');
      return t;
    },
    functionFiles: async () => ({}),
    save: () => Promise.reject(new Error('the document methods save with replace')),
    replace: async (_dir, file, text, expected) => {
      race.edit?.();
      const current = disk.get(file) ?? null;
      if (current !== expected) return { ok: false, current };
      disk.set(file, text);
      race.after?.();
      return { ok: true };
    },
    onExternalChange: () => () => {},
    watchFolder: (_folder, on) => {
      on.onFiles([...disk].map(([file, text]) => ({ file, text })));
      return () => {};
    },
  };
  return { disk, race, unreadable, sketch };
}

type Compiler = {
  compile: (code: string, o: ReturnType<typeof compileOptionsFor>) => CompileResult;
};

/** `sc` = the real shader compiler. */
export const compileWith =
  (sc: Compiler) =>
  async (req: CompileRequest): Promise<CompileResponse> => {
    const { code, options } = compileCallFor(req);
    return {
      sketchPath: req.sketchPath,
      fragmentId: req.fragmentId,
      revision: req.revision,
      result: sc.compile(code, options),
      hostError: null,
      timing: { convertMs: 0, utilityRoundTripMs: 0, ipcRoundTripMs: 0 },
      wasmLoads: 1,
    };
  };

export type Reply = {
  result?: Record<string, unknown>;
  error?: { code: string; message: string; data?: unknown };
};

/** Call `<api>.<method>` while the output draws frames (`frame` null: it draws none). */
export function docCaller(reg: ApiHandlerRegistry, api: string, frame: (() => void) | null) {
  const raw = async (method: string, p: unknown = {}): Promise<Reply> => {
    let done = false;
    const answer = dispatchApiCall(reg, { id: 1, method: `${api}.${method}`, params: p }).finally(
      () => void (done = true),
    );
    while (!done) {
      frame?.();
      await new Promise((r) => setTimeout(r, 1));
    }
    return (await answer) as Reply;
  };
  const call = async (method: string, p: unknown = {}) => {
    const r = await raw(method, p);
    if (r.error) throw new Error(`${r.error.code}: ${r.error.message}`);
    return r.result!;
  };
  return { raw, call };
}

export const setOp = (path: string[], value: unknown) => ({ op: 'set', path, value });
