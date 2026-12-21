// G2b: an effect with `{expr}` params and no module file still goes through the compiler.
import { describe, expect, it } from 'vitest';
import type { CompiledVfxModule } from '@render-riff/vfx';
import { effectModulesLoader } from './module-files';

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
});
