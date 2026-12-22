// G2b: an effect with `{expr}` params and no module file still goes through the compiler.
import { describe, expect, it } from 'vitest';
import type { CompiledVfxModule } from '@render-riff/vfx';
import type { VfxModuleResult } from '@render-riff/shader-compiler-wasm/types';
import type { CompileRequest, CompileResponse } from '../../../../shared/compiler-protocol';
import { effectModulesLoader, setModuleCompile } from './module-files';

const doc = (params: Record<string, unknown>) => ({
  update: [{ id: 'drag', module: 'Drag', params }],
});

describe('effectModulesLoader', () => {
  it('compiles {expr} params (compile id xp_<module>_<param>); nothing to compile = no call', async () => {
    const ids: string[] = [];
    const compiler = async (id: string) => {
      ids.push(id);
      return { ok: true } as CompiledVfxModule;
    };
    const load = async () => '';
    const loader = effectModulesLoader(load, compiler);
    expect((await loader(doc({ coefficient: 2 }))).modules.size).toBe(0);
    expect(ids).toEqual([]);
    const r = await loader(doc({ coefficient: { expr: '1.0 + time' } }));
    expect(ids).toEqual(['xp_drag_coefficient']);
    expect([...r.modules.keys()]).toEqual(['drag.coefficient']);
    const none = await effectModulesLoader(load, null)(doc({ coefficient: { expr: '1.0' } }));
    expect(none.errors).toEqual(['param expressions: no shader compiler in this window']);
  });

  it('without a compiler argument: the engine service compile, looked up per load (F6-7)', async () => {
    const load = async () => '';
    const loader = effectModulesLoader(load); // made before the engine service exists
    const before = await loader(doc({ coefficient: { expr: '1.0' } }));
    expect(before.errors).toEqual(['param expressions: no shader compiler in this window']);
    const seen: string[] = [];
    const compile = async (req: CompileRequest): Promise<CompileResponse> => {
      seen.push(req.fragmentId);
      return {
        sketchPath: req.sketchPath,
        fragmentId: req.fragmentId,
        revision: req.revision,
        result: null,
        hostError: null,
        timing: { convertMs: 0, utilityRoundTripMs: 0, ipcRoundTripMs: 0 },
        wasmLoads: 0,
        vfxModule: { ok: true } as VfxModuleResult,
      };
    };
    setModuleCompile(compile);
    try {
      const after = await loader(doc({ coefficient: { expr: '1.0' } }));
      expect(after.errors).toEqual([]);
      expect(seen).toEqual(['vfxModule:xp_drag_coefficient']);
    } finally {
      setModuleCompile(null);
    }
  });
});
