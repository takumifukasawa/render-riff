import { describe, expect, it } from 'vitest';
import {
  builtinEffectFile,
  effectTemplate,
  serializeEffectFile,
  type EffectDef,
} from '@render-riff/vfx';
import {
  applyVfxOps,
  checkVfxOps,
  createVfxDoc,
  createVfxDocs,
  loadVfxDocs,
  undoVfxDoc,
  vfxFileChanged,
  type VfxLaneRebuild,
} from './vfx-docs';
import { loadShaderCompiler, wasmEntryPath } from '@render-riff/shader-compiler-wasm';
import { existsSync } from 'node:fs';
import { effectModulesLoader } from './module-files';

function setup(opts: { fail?: boolean; lanes?: string[]; compile?: boolean } = {}) {
  const disk = new Map<string, string>([
    ['mine.vfx.json', serializeEffectFile(effectTemplate('mine'))],
    ['broken.vfx.json', '{ nope'],
  ]);
  const saves: [string, string][] = [];
  const rebuilds: [string, EffectDef, number][] = [];
  const logs: string[] = [];
  let rev = 0;
  const load = async (_dir: string, file?: string, fallback?: string) => {
    const t = disk.get(file!) ?? fallback;
    if (t === undefined) throw new Error('ENOENT');
    disk.set(file!, t);
    return t;
  };
  const sc = opts.compile ? loadShaderCompiler(wasmEntryPath) : null;
  const docs = createVfxDocs({
    ...(sc
      ? { loadModules: effectModulesLoader(load, async (id, src) => sc.compileVfxModule(id, src)) }
      : {}),
    sketch: {
      list: async () => [...disk.keys()].sort(),
      load,
      save: async (_dir, text, file) => {
        saves.push([file!, text]);
        disk.set(file!, text);
      },
    },
    rebuild: async (id, def, modules): Promise<VfxLaneRebuild[]> => {
      rebuilds.push([id, def, modules.size]);
      return (opts.lanes ?? ['a']).map((lane) =>
        opts.fail
          ? { lane, revision: ++rev, status: 'failed', errors: ['post: 1:1 nope'] }
          : { lane, revision: ++rev, status: 'applied' },
      );
    },
    lanesOf: () => opts.lanes ?? ['a'],
    bindings: () => [
      { source: 'MIDI slot 3', id: 'vfx.a.life.min' },
      { source: 'timeline show', id: 'vfx.a.throttle' },
    ],
    log: (_l, m) => logs.push(m),
  });
  return { docs, disk, saves, rebuilds, logs };
}

const setLifeMax = {
  op: 'set' as const,
  path: ['initialize', 'life', 'params', 'max'],
  value: 0.5,
};

describe('G1c vfx docs', () => {
  it('lists the project effect files; an invalid file keeps its problems', async () => {
    const { docs } = setup();
    expect(await loadVfxDocs(docs)).toEqual(['broken', 'mine']);
    expect(docs.files.get('mine')!.history).not.toBeNull();
    expect(docs.files.get('broken')!.history).toBeNull();
    expect(docs.files.get('broken')!.problems[0]).toMatch(/^vfx\/broken\.vfx\.json: not JSON/);
  });

  it('vfx.check never touches the live output: no write, no rebuild, the document unchanged', async () => {
    const { docs, saves, rebuilds } = setup();
    await loadVfxDocs(docs);
    const before = docs.files.get('mine')!.history!.doc;
    const ok = await checkVfxOps(docs, 'mine', [setLifeMax]);
    expect(ok.ok).toBe(true);
    const bad = await checkVfxOps(docs, 'mine', [
      { op: 'set', path: ['update', 'age', 'module'], value: 'Nope' },
    ]);
    expect(bad.ok).toBe(false);
    expect(bad.errors[0]).toMatch(/^vfx\/mine\.vfx\.json: update\.age/);
    expect(saves).toEqual([]);
    expect(rebuilds).toEqual([]);
    expect(docs.files.get('mine')!.history!.doc).toBe(before);
  });

  it('apply writes the file, rebuilds the lanes and answers their revision; undo goes back through doc-ops', async () => {
    const { docs, disk, saves, rebuilds } = setup();
    await loadVfxDocs(docs);
    const original = disk.get('mine.vfx.json')!;
    const r = await applyVfxOps(docs, 'mine', [setLifeMax], 'longer life');
    expect(r).toMatchObject({ status: 'applied', revision: 1, opCount: 1, errors: [] });
    expect(rebuilds[0]![1].initialize.find((m) => m.id === 'life')!.params!['max']).toBe(0.5);
    expect(JSON.parse(saves[0]![1]).initialize[1].params.max).toBe(0.5);
    const h = docs.files.get('mine')!.history!;
    expect(h.undo.map((s) => s.label)).toEqual(['longer life']);
    const u = await undoVfxDoc(docs, 'mine');
    expect(u!.status).toBe('applied');
    expect(disk.get('mine.vfx.json')).toBe(original);
    expect(rebuilds[1]![1].initialize.find((m) => m.id === 'life')!.params!['max']).toBe(
      effectTemplate('mine').initialize.find((m) => m.id === 'life')!.params!['max'],
    );
    expect(await undoVfxDoc(docs, 'mine')).toBeNull();
  });

  it('an invalid result is answered failed / validate at once: nothing written, nothing rebuilt', async () => {
    const { docs, saves, rebuilds } = setup();
    await loadVfxDocs(docs);
    const r = await applyVfxOps(docs, 'mine', [{ op: 'remove', path: ['update', 'age'] }]);
    expect(r.status).toBe('failed');
    expect(r.stage).toBe('validate');
    expect(r.errors.join()).toMatch(/AgeAndKill/);
    expect(saves).toEqual([]);
    expect(rebuilds).toEqual([]);
    await expect(
      applyVfxOps(docs, 'mine', [{ op: 'remove', path: ['nope', 3] }]),
    ).rejects.toMatchObject({ apiError: { code: 'invalid' } });
    await expect(applyVfxOps(docs, 'nothing', [setLifeMax])).rejects.toMatchObject({
      apiError: { code: 'invalid' },
    });
    await expect(applyVfxOps(docs, 'broken', [setLifeMax])).rejects.toThrow(/no valid version/);
  });

  it('a lane that fails to build answers failed / build (the lanes keep the previous look)', async () => {
    const { docs, logs } = setup({ fail: true });
    await loadVfxDocs(docs);
    const r = await applyVfxOps(docs, 'mine', [setLifeMax]);
    expect(r).toMatchObject({ status: 'failed', stage: 'build', revision: 1 });
    expect(r.errors).toEqual(['lane a: post: 1:1 nope']);
    expect(logs.some((l) => l.includes('keep running'))).toBe(true);
  });

  it('dangling bindings come back as warnings when a module goes away', async () => {
    const { docs } = setup();
    await loadVfxDocs(docs);
    const r = await applyVfxOps(docs, 'mine', [
      { op: 'set', path: ['initialize', 'life', 'id'], value: 'life2' },
    ]);
    expect(r.status).toBe('applied');
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatch(/^MIDI slot 3: vfx\.a\.life\.min names no param of lane a/);
    expect(
      (
        await checkVfxOps(
          docs,
          'mine',
          [setLifeMax].map((o) => ({ ...o, path: ['initialize', 'life2', 'params', 'max'] })),
        )
      ).warnings,
    ).toHaveLength(1);
  });

  it('an outside change rebuilds the lanes; an invalid one is a warning and rebuilds nothing', async () => {
    const { docs, rebuilds, logs } = setup();
    await loadVfxDocs(docs);
    const next = effectTemplate('mine');
    next.capacity = 1234;
    const r = await vfxFileChanged(docs, 'mine.vfx.json', serializeEffectFile(next));
    expect(r).toEqual([{ lane: 'a', revision: 1, status: 'applied' }]);
    expect(rebuilds[0]![1].capacity).toBe(1234);
    expect(docs.files.get('mine')!.history!.undo.map((s) => s.kind)).toEqual(['takeover']);
    expect(await vfxFileChanged(docs, 'mine.vfx.json', '{"schema": 1}')).toBeNull();
    expect(rebuilds).toHaveLength(1);
    expect(logs.at(-1)).toMatch(/keep running/);
    expect((docs.files.get('mine')!.history!.doc as EffectDef).capacity).toBe(1234);
  });

  it('create writes a copy of a built-in; an existing name or a built-in id is refused', async () => {
    const { docs, disk } = setup();
    const c = await createVfxDoc(docs, 'sparks', 'trails');
    expect((c.effect as EffectDef).id).toBe('sparks');
    expect(JSON.parse(disk.get('sparks.vfx.json')!).render).toEqual(
      JSON.parse(builtinEffectFile('trails')!.text).render,
    );
    await expect(createVfxDoc(docs, 'sparks')).rejects.toThrow(/already exists/);
    await expect(createVfxDoc(docs, 'pointcloud')).rejects.toThrow(/already exists/);
    await expect(createVfxDoc(docs, 'bad-name')).rejects.toMatchObject({
      apiError: { code: 'invalid' },
    });
  });

  it.skipIf(!existsSync(wasmEntryPath))(
    'G2a: a module file is compiled with the effect; a change of it rebuilds; a broken one keeps the lanes',
    async () => {
      const { docs, disk, rebuilds, logs } = setup({ compile: true });
      const mod = (k: string) => `/* rr-module
{ "reads": ["particle.velocity"], "writes": ["particle.velocity"] }
*/
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime) {
    particle.velocity.y += ${k} * deltaTime;
}
`;
      disk.set('lift.glsl', mod('1.0'));
      const def = effectTemplate('mine');
      def.update = [{ id: 'lift', module: 'lift.glsl' }, ...def.update];
      disk.set('mine.vfx.json', serializeEffectFile(def));
      await loadVfxDocs(docs);
      expect(docs.files.get('mine')!.problems).toEqual([]);
      expect(docs.files.get('mine')!.modules.get('lift')?.compiled.ok).toBe(true);
      // the module file changed outside: the effect's lanes rebuild with it
      disk.set('lift.glsl', mod('2.0'));
      const r = await vfxFileChanged(docs, 'lift.glsl', mod('2.0'));
      expect(r).toEqual([{ lane: 'a', revision: 1, status: 'applied' }]);
      expect(rebuilds.at(-1)![2]).toBe(1);
      expect(docs.files.get('mine')!.modules.get('lift')!.source).toContain('2.0');
      // broken: a line-numbered error, no rebuild, the document keeps the last valid modules
      disk.set('lift.glsl', mod('nope'));
      expect(await vfxFileChanged(docs, 'lift.glsl', mod('nope'))).toEqual([]);
      expect(rebuilds).toHaveLength(1);
      expect(docs.files.get('mine')!.problems.join('\n')).toMatch(/lift\.glsl:5:/);
      expect(logs.at(-1)).toMatch(/keep running/);
      expect(docs.files.get('mine')!.modules.get('lift')!.source).toContain('2.0');
      // an unrelated module file touches nothing
      expect(await vfxFileChanged(docs, 'other.glsl', '')).toEqual([]);
    },
  );

  it.skipIf(!existsSync(wasmEntryPath))(
    'G2b: vfx.check / vfx.apply take {expr} / {bind} param values; a broken expression names <module>.<param>:<column>',
    async () => {
      const { docs, rebuilds, saves } = setup({ compile: true });
      await loadVfxDocs(docs);
      const size = (value: unknown) => ({
        op: 'set' as const,
        path: ['initialize', 'size', 'params', 'size'],
        value,
      });
      const bad = await checkVfxOps(docs, 'mine', [size({ expr: '0.004 * nope' })]);
      expect(bad.ok).toBe(false);
      expect(bad.errors).toContain(
        'vfx/mine.vfx.json: initialize.size.size:9: Unknown variable: nope',
      );
      const good = await checkVfxOps(docs, 'mine', [
        size({ expr: '0.004 + 0.002 * particle.random' }),
      ]);
      expect(good).toMatchObject({ ok: true, errors: [] });
      expect(saves).toEqual([]);
      const r = await applyVfxOps(docs, 'mine', [size({ bind: 'particle.random' })], 'bind');
      expect(r).toMatchObject({ status: 'applied', errors: [] });
      const e = await applyVfxOps(
        docs,
        'mine',
        [size({ expr: '0.004 + 0.002 * particle.random' })],
        'expr',
      );
      expect(e).toMatchObject({ status: 'applied', errors: [] });
      expect(rebuilds.at(-1)![2]).toBe(1); // the compiled expression goes to the lanes
      expect(JSON.parse(saves.at(-1)![1]).initialize[2].params.size).toEqual({
        expr: '0.004 + 0.002 * particle.random',
      });
    },
  );
});
