import { describe, expect, it } from 'vitest';
import { shaderKey, type ShaderTableEntry } from '../../desktop/src/shared/export/shader-table';
import { createTableCompiler, parseShaderTable } from './shader-compiler';

const req = (fragmentId: string, code: string) => ({
  sketchPath: 'free-particles/acceleration.glsl',
  fragmentId,
  code,
  revision: 7,
});

async function tableOf(
  r: { fragmentId: string; code: string },
  e: Partial<ShaderTableEntry>,
): Promise<Record<string, ShaderTableEntry>> {
  return {
    [await shaderKey(r)]: {
      kind: 'slot',
      id: r.fragmentId,
      source: 'free-particles/acceleration.glsl',
      text: '@compute fn main() {}',
      map: [],
      ...e,
    },
  };
}

describe('createTableCompiler', () => {
  it('answers a request from the table by shaderKey (the compiled text as wgsl)', async () => {
    const r = req('acceleration', 'vec3 a;');
    const missing: unknown[] = [];
    const c = createTableCompiler(await tableOf(r, {}), (m) => missing.push(m));
    const res = await c.compile(r);
    expect(res.hostError).toBeNull();
    expect(res.revision).toBe(7);
    expect(res.result?.ok).toBe(true);
    expect(res.result?.wgsl).toBe('@compute fn main() {}');
    expect(res.result?.diagnostics).toEqual([]);
    expect(missing).toEqual([]);
  });

  it('passes the vfxModule result of a module entry', async () => {
    const r = req('vfxModule:wobble', 'void m() {}');
    const vfxModule = { ok: true } as unknown as ShaderTableEntry['vfxModule'];
    const c = createTableCompiler(await tableOf(r, { kind: 'vfxModule', vfxModule }), () => {});
    expect((await c.compile(r)).vfxModule).toBe(vfxModule);
  });

  it('a missing key is a host error naming the shader and is reported, never a silent result', async () => {
    const r = req('acceleration', 'vec3 a;');
    const missing: { shader: string; source: string }[] = [];
    const c = createTableCompiler(await tableOf(r, {}), (m) => missing.push(m));
    const res = await c.compile({ ...r, code: 'vec3 changed;' });
    expect(res.result).toBeNull();
    expect(res.hostError).toContain('slot/acceleration');
    expect(res.hostError).toContain('free-particles/acceleration.glsl');
    expect(res.hostError).toContain('shaders.json');
    expect(missing).toEqual([
      { shader: 'slot/acceleration', source: 'free-particles/acceleration.glsl' },
    ]);
  });

  it('restart does nothing (no compiler process)', async () => {
    await expect(createTableCompiler({}, () => {}).restart()).resolves.toBeUndefined();
  });
});

describe('parseShaderTable', () => {
  it('reads the table of an export.shaders result', () => {
    expect(parseShaderTable({ table: { k: { text: 'x' } }, problems: [] })).toEqual({
      k: { text: 'x' },
    });
  });
  it('refuses anything else', () => {
    expect(parseShaderTable(null)).toBeNull();
    expect(parseShaderTable({ table: [] })).toBeNull();
    expect(parseShaderTable({})).toBeNull();
  });
});
