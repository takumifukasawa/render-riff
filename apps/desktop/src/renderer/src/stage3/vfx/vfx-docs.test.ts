import { describe, expect, it } from 'vitest';
import {
  builtinEffectFile,
  effectTemplate,
  serializeEffectFile,
  type EffectDef,
  type VfxBinding,
  type VfxEffectEntity,
} from '@render-riff/vfx';
import {
  applyModuleText,
  applyVfxOps,
  checkVfxOps,
  createVfxDoc,
  createVfxDocs,
  loadVfxDocs,
  readVfxDoc,
  redoVfxDoc,
  subscribeVfxDocs,
  undoVfxDoc,
  vfxDocModuleFilesOf,
  vfxFileChanged,
  type VfxDocChange,
  type VfxLaneRebuild,
} from './vfx-docs';
import { loadShaderCompiler, wasmEntryPath } from '@render-riff/shader-compiler-wasm';
import { existsSync } from 'node:fs';
import { effectModulesLoader } from './module-files';
import type { AppliedModules } from './applied-modules';

function setup(
  opts: {
    fail?: boolean;
    lanes?: string[];
    compile?: boolean;
    entities?: VfxEffectEntity[];
    bindings?: VfxBinding[];
  } = {},
) {
  const ctl = { saveFails: false };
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
  const applied: AppliedModules = new Map();
  const sc = opts.compile ? loadShaderCompiler(wasmEntryPath) : null;
  const docs = createVfxDocs({
    ...(sc
      ? {
          applied,
          loadModules: effectModulesLoader(
            load,
            async (id, src) => sc.compileVfxModule(id, src),
            applied,
          ),
        }
      : {}),
    sketch: {
      list: async () => [...disk.keys()].sort(),
      load,
      save: async (_dir, text, file) => {
        if (ctl.saveFails) throw new Error('EROFS: read-only file system');
        saves.push([file!, text]);
        disk.set(file!, text);
      },
      replace: async (_dir, file, text, expected) => {
        if (ctl.saveFails) throw new Error('EROFS: read-only file system');
        const current = disk.get(file) ?? null;
        if (current !== expected) return { ok: false, current };
        saves.push([file, text]);
        disk.set(file, text);
        return { ok: true };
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
    ...(opts.entities ? { entitiesOf: () => opts.entities! } : {}),
    bindings: () =>
      opts.bindings ?? [
        { source: 'MIDI slot 3', id: 'vfx.a.life.min' },
        { source: 'timeline show', id: 'vfx.a.throttle' },
      ],
    log: (_l, m) => logs.push(m),
  });
  return { docs, disk, saves, rebuilds, logs, ctl };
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

  it('S1 / S2: an edit of a range answers what it disconnects, once; without Stage 3 too', async () => {
    const id = 'vfx.e1.g.value';
    const { docs, logs } = setup({
      lanes: [],
      entities: [{ id: 'e1', params: { g: { value: 3 } } }, { id: 'e2' }],
      bindings: [
        { source: 'MIDI slot 0', id, midi: true },
        { source: 'timeline show', id },
      ],
    });
    await loadVfxDocs(docs);
    const value = { id: 'g', module: 'Value', range: [0, 4], params: { value: 1 } };
    const range = ['update', 'g', 'range'];
    const added = await applyVfxOps(docs, 'mine', [{ op: 'insert', path: ['update'], value }]);
    expect(added).toMatchObject({ status: 'stored', warnings: [] });
    const narrow = { op: 'set' as const, path: range, value: [0, 2] };
    const dropped = [
      expect.stringMatching(/^entity e1: .*g\.value = 3 .*3 is out of range \[0, 2\]/),
    ];
    expect((await checkVfxOps(docs, 'mine', [narrow])).warnings).toEqual(dropped);
    expect((await applyVfxOps(docs, 'mine', [narrow])).warnings).toEqual(dropped);
    expect(logs).toEqual([]); // the lane says it in the Console
    expect((await applyVfxOps(docs, 'mine', [{ ...narrow, value: [0, 1] }])).warnings).toEqual([]);
    const off = [{ op: 'remove' as const, path: range }];
    const deaf = [expect.stringMatching(/^MIDI slot 0: vfx\.e1\.g\.value has no range now/)];
    expect((await checkVfxOps(docs, 'mine', off)).warnings).toEqual(deaf);
    expect((await applyVfxOps(docs, 'mine', off)).warnings).toEqual(deaf);
    expect(logs).toEqual([expect.stringContaining('MIDI slot 0')]);
    const again = { op: 'set' as const, path: ['update', 'g', 'params', 'value'], value: 2 };
    expect((await applyVfxOps(docs, 'mine', [again])).warnings).toEqual([]);
    // the steps back and forth say it as well
    await undoVfxDoc(docs, 'mine');
    await undoVfxDoc(docs, 'mine');
    expect((await redoVfxDoc(docs, 'mine'))!.warnings).toEqual(deaf);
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

  it('create copies the free particles before the project has their file', async () => {
    const { docs, disk } = setup({ compile: true });
    const c = await createVfxDoc(docs, 'freeRed', 'freeParticles');
    expect(c.effect).toMatchObject({ id: 'freeRed', initialize: [{ module: 'FreeSpawn' }] });
    expect(disk.has('freeParticles.vfx.json')).toBe(false);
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

  it('DA2: create refuses a name that differs from an effect only in case (one file on macOS / Windows)', async () => {
    const { docs, disk, saves } = setup();
    await createVfxDoc(docs, 'sparks');
    const before = new Map(disk);
    const writes = saves.length;
    for (const [name, has] of [
      ['Sparks', 'sparks'],
      ['MINE', 'mine'],
      ['PointCloud', 'pointcloud'],
    ] as const)
      await expect(createVfxDoc(docs, name)).rejects.toMatchObject({
        message: expect.stringContaining(`effect "${has}" already exists`),
        apiError: { code: 'invalid', data: { path: ['name'] } },
      });
    expect(new Map(disk)).toEqual(before);
    expect(saves).toHaveLength(writes);
  });

  it('DA2: create never writes over a file that appeared meanwhile', async () => {
    const { docs, disk } = setup();
    await loadVfxDocs(docs);
    const { replace } = docs.deps.sketch;
    docs.deps.sketch.replace = (...args) => {
      disk.set('late.vfx.json', 'theirs');
      return replace(...args);
    };
    await expect(createVfxDoc(docs, 'late')).rejects.toThrow(/already exists/);
    expect(disk.get('late.vfx.json')).toBe('theirs');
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
      // G-R2: the HUD's lane functions of the effect (an unknown effect has none)
      expect(vfxDocModuleFilesOf(docs, 'mine')).toEqual(['lift.glsl']);
      expect(vfxDocModuleFilesOf(docs, 'absent')).toEqual([]);
      expect(vfxDocModuleFilesOf(null, 'mine')).toEqual([]);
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
    'RX1: a module file that is broken when its effect is read for the first time is a warning; fixed, the lanes rebuild',
    async () => {
      const { docs, disk, rebuilds, logs } = setup({ compile: true });
      const mod = (k: string) => `/* rr-module
{ "reads": ["particle.velocity"], "writes": ["particle.velocity"] }
*/
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime) {
    particle.velocity.y += ${k} * deltaTime;
}
`;
      const def = effectTemplate('mine');
      def.update = [{ id: 'lift', module: 'lift.glsl' }, ...def.update];
      disk.set('mine.vfx.json', serializeEffectFile(def));
      disk.set('lift.glsl', mod('nope')); // no document was read before this change
      expect(await vfxFileChanged(docs, 'lift.glsl', mod('nope'))).toEqual([]);
      expect(rebuilds).toEqual([]);
      expect(logs.filter((l) => /lift\.glsl:5:/.test(l) && /keep running/.test(l))).toHaveLength(1);
      disk.set('lift.glsl', mod('1.0'));
      expect(await vfxFileChanged(docs, 'lift.glsl', mod('1.0'))).toEqual([
        { lane: 'a', revision: 1, status: 'applied' },
      ]);
      expect(docs.files.get('mine')!.problems).toEqual([]);
      expect(docs.files.get('mine')!.history).not.toBeNull();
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

describe('G3-1a vfx docs: serial edits, redo, change notices, last build', () => {
  const setCapacity = { op: 'set' as const, path: ['capacity'], value: 999 };

  it('two overlapping applies leave the file and the document equal (applies run one at a time)', async () => {
    const { docs, disk } = setup();
    await loadVfxDocs(docs);
    const [a, b] = await Promise.all([
      applyVfxOps(docs, 'mine', [setLifeMax], 'a'),
      applyVfxOps(docs, 'mine', [setCapacity], 'b'),
    ]);
    expect([a.status, b.status]).toEqual(['applied', 'applied']);
    const doc = docs.files.get('mine')!.history!.doc as EffectDef;
    expect(JSON.parse(disk.get('mine.vfx.json')!)).toEqual(doc);
    expect(doc.capacity).toBe(999);
    expect(doc.initialize.find((m) => m.id === 'life')!.params!['max']).toBe(0.5);
    expect(docs.files.get('mine')!.history!.undo.map((s) => s.label)).toEqual(['a', 'b']);
  });

  it('an apply and an undo started together do not interleave', async () => {
    const { docs, disk } = setup();
    await loadVfxDocs(docs);
    await applyVfxOps(docs, 'mine', [setLifeMax], 'a');
    await Promise.all([undoVfxDoc(docs, 'mine'), applyVfxOps(docs, 'mine', [setCapacity], 'b')]);
    const doc = docs.files.get('mine')!.history!.doc;
    expect(JSON.parse(disk.get('mine.vfx.json')!)).toEqual(doc);
  });

  it('undo -> redo gives the same document and file; the labels say what moves', async () => {
    const { docs, disk } = setup();
    await loadVfxDocs(docs);
    await applyVfxOps(docs, 'mine', [setLifeMax], 'longer life');
    const after = docs.files.get('mine')!.history!.doc;
    const text = disk.get('mine.vfx.json');
    expect(await redoVfxDoc(docs, 'mine')).toBeNull();
    expect((await undoVfxDoc(docs, 'mine'))!.status).toBe('applied');
    const h = docs.files.get('mine')!.history!;
    expect(h.redo.map((s) => s.label)).toEqual(['longer life']);
    const r = await redoVfxDoc(docs, 'mine');
    expect(r!.status).toBe('applied');
    expect(docs.files.get('mine')!.history!.doc).toEqual(after);
    expect(disk.get('mine.vfx.json')).toBe(text);
    expect(h.redo).toEqual([]);
  });

  it('one change notice per change (with the effect name); none for a refused or failed edit', async () => {
    const { docs, disk } = setup();
    await loadVfxDocs(docs);
    const seen: VfxDocChange[] = [];
    const off = subscribeVfxDocs(docs, (c) => seen.push(c));
    await applyVfxOps(docs, 'mine', [setLifeMax]);
    expect(seen.map((c) => c.name)).toEqual(['mine']);
    await applyVfxOps(docs, 'mine', [{ op: 'remove', path: ['update', 'age'] }]); // failed / validate
    await expect(
      applyVfxOps(docs, 'mine', [{ op: 'remove', path: ['nope', 3] }]),
    ).rejects.toThrow();
    expect(seen).toHaveLength(1);
    await undoVfxDoc(docs, 'mine');
    await redoVfxDoc(docs, 'mine');
    const next = effectTemplate('mine');
    next.capacity = 1234;
    await vfxFileChanged(docs, 'mine.vfx.json', serializeEffectFile(next));
    disk.set('mine.vfx.json', '{ nope');
    await vfxFileChanged(docs, 'mine.vfx.json', '{ nope'); // problems change: a notice too
    expect(seen.map((c) => c.name)).toEqual(['mine', 'mine', 'mine', 'mine', 'mine']);
    expect(seen.map((c) => c.rev)).toEqual([...seen.map((c) => c.rev)].sort((x, y) => x - y));
    expect(seen.at(-1)!.rev).toBe(docs.rev);
    off();
    disk.set('mine.vfx.json', serializeEffectFile(next)); // DA2: edited again once it is valid
    await vfxFileChanged(docs, 'mine.vfx.json', serializeEffectFile(next));
    await applyVfxOps(docs, 'mine', [setCapacity]);
    expect(seen).toHaveLength(5);
  });

  it('keeps the last rebuild result of each document', async () => {
    const ok = setup();
    await loadVfxDocs(ok.docs);
    expect(ok.docs.files.get('mine')!.build).toBeNull();
    await applyVfxOps(ok.docs, 'mine', [setLifeMax]);
    expect(ok.docs.files.get('mine')!.build).toEqual({
      status: 'applied',
      revision: 1,
      errors: [],
    });
    const bad = setup({ fail: true });
    await loadVfxDocs(bad.docs);
    await applyVfxOps(bad.docs, 'mine', [setLifeMax]);
    expect(bad.docs.files.get('mine')!.build).toEqual({
      status: 'failed',
      revision: 1,
      errors: ['lane a: post: 1:1 nope'],
    });
    const none = setup({ lanes: [] });
    await loadVfxDocs(none.docs);
    await applyVfxOps(none.docs, 'mine', [setLifeMax]);
    expect(none.docs.files.get('mine')!.build).toEqual({
      status: 'stored',
      revision: null,
      errors: [],
    });
  });

  it.skipIf(!existsSync(wasmEntryPath))(
    'a failing undo / redo answers failed / validate and leaves the history where it was',
    async () => {
      const { docs, disk, saves } = setup({ compile: true });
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
      // undo would bring back a module whose file is broken now
      expect(
        (await applyVfxOps(docs, 'mine', [{ op: 'remove', path: ['update', 'lift'] }], 'drop'))
          .status,
      ).toBe('applied');
      disk.set('lift.glsl', mod('nope'));
      const h = docs.files.get('mine')!.history!;
      const doc = h.doc;
      const writes = saves.length;
      const seen: VfxDocChange[] = [];
      subscribeVfxDocs(docs, (c) => seen.push(c));
      const u = await undoVfxDoc(docs, 'mine');
      expect(u).toMatchObject({ status: 'failed', stage: 'validate', revision: null, lanes: [] });
      expect(u!.errors.join('\n')).toMatch(/lift\.glsl:5:/);
      expect(h.doc).toBe(doc);
      expect(h.undo.map((s) => s.label)).toEqual(['drop']);
      expect(h.redo).toEqual([]);
      expect(saves).toHaveLength(writes);
      expect(seen).toEqual([]);
      // redo: the same, the other way (redo would put the broken module back)
      disk.set('lift.glsl', mod('1.0'));
      expect((await undoVfxDoc(docs, 'mine'))!.status).toBe('applied'); // lift back
      await applyVfxOps(docs, 'mine', [{ op: 'remove', path: ['update', 'lift'] }], 'drop2');
      await applyVfxOps(
        docs,
        'mine',
        [{ op: 'insert', path: ['update'], index: 0, value: { id: 'lift', module: 'lift.glsl' } }],
        'add',
      );
      expect((await undoVfxDoc(docs, 'mine'))!.status).toBe('applied');
      disk.set('lift.glsl', mod('nope'));
      const before = h.doc;
      const undoLabels = h.undo.map((s) => s.label);
      expect(await redoVfxDoc(docs, 'mine')).toMatchObject({ status: 'failed', stage: 'validate' });
      expect(h.doc).toBe(before);
      expect(h.undo.map((s) => s.label)).toEqual(undoLabels);
      expect(h.redo.map((s) => s.label)).toEqual(['add']);
    },
  );
});

describe('G-R1 vfx docs: review fixes', () => {
  it('F1: a save that fails leaves the history, the file and the lanes as they were (the error is reported)', async () => {
    const { docs, disk, rebuilds, logs, ctl } = setup();
    await loadVfxDocs(docs);
    const before = docs.files.get('mine')!.history!.doc;
    const original = disk.get('mine.vfx.json');
    ctl.saveFails = true;
    await expect(applyVfxOps(docs, 'mine', [setLifeMax], 'longer life')).rejects.toThrow(/EROFS/);
    const h = docs.files.get('mine')!.history!;
    expect(h.doc).toBe(before);
    expect(h.undo).toHaveLength(0);
    expect(disk.get('mine.vfx.json')).toBe(original);
    expect(rebuilds).toEqual([]);
    expect(logs.some((l) => /mine.*not saved.*EROFS/.test(l))).toBe(true);
    ctl.saveFails = false;
    await applyVfxOps(docs, 'mine', [setLifeMax], 'longer life');
    ctl.saveFails = true;
    await expect(undoVfxDoc(docs, 'mine')).rejects.toThrow(/EROFS/);
    expect(h.undo.map((s) => s.label)).toEqual(['longer life']);
    expect(h.redo).toHaveLength(0);
    ctl.saveFails = false;
    await undoVfxDoc(docs, 'mine');
    ctl.saveFails = true;
    await expect(redoVfxDoc(docs, 'mine')).rejects.toThrow(/EROFS/);
    expect(h.undo).toHaveLength(0);
    expect(h.redo).toHaveLength(1);
  });

  // DA2: this test let the edit overwrite the invalid file (the defect of the pre-push review)
  it('F4 / DA2: an effect whose file became invalid outside is not edited until the file is valid', async () => {
    const { docs, disk, saves } = setup();
    await loadVfxDocs(docs);
    const valid = disk.get('mine.vfx.json')!;
    await applyVfxOps(docs, 'mine', [setLifeMax]);
    await applyVfxOps(docs, 'mine', [{ ...setLifeMax, value: 0.25 }]);
    await undoVfxDoc(docs, 'mine'); // a step to undo and one to redo
    disk.set('mine.vfx.json', '{ nope');
    await vfxFileChanged(docs, 'mine.vfx.json', '{ nope');
    const h = docs.files.get('mine')!.history!;
    const [doc, writes] = [h.doc, saves.length];
    const refusal = {
      message: expect.stringMatching(
        /^vfx\/mine\.vfx\.json: not JSON.*correct the file itself first$/,
      ),
      apiError: { code: 'invalid', data: { problems: [expect.stringMatching(/not JSON/)] } },
    };
    await expect(applyVfxOps(docs, 'mine', [setLifeMax])).rejects.toMatchObject(refusal);
    await expect(checkVfxOps(docs, 'mine', [setLifeMax])).rejects.toMatchObject(refusal);
    await expect(undoVfxDoc(docs, 'mine')).rejects.toMatchObject(refusal);
    await expect(redoVfxDoc(docs, 'mine')).rejects.toMatchObject(refusal);
    expect(disk.get('mine.vfx.json')).toBe('{ nope');
    expect(saves).toHaveLength(writes);
    expect(h.doc).toBe(doc);
    // valid again: it is edited again
    disk.set('mine.vfx.json', valid);
    await vfxFileChanged(docs, 'mine.vfx.json', valid);
    expect(docs.files.get('mine')!.problems).toEqual([]);
    expect((await applyVfxOps(docs, 'mine', [setLifeMax])).status).toBe('applied');
    expect((await undoVfxDoc(docs, 'mine'))!.status).toBe('applied');
    expect(disk.get('mine.vfx.json')).toBe(valid);
  });

  it.skipIf(!existsSync(wasmEntryPath))(
    'DA2: a broken module file: the edit that takes it out still works; an outside text that names it waits for the module',
    async () => {
      const mod = (k: string) => `/* rr-module
{ "reads": ["particle.velocity"], "writes": ["particle.velocity"] }
*/
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime) {
    particle.velocity.y += ${k} * deltaTime;
}
`;
      const plain = serializeEffectFile(effectTemplate('mine'));
      const def = effectTemplate('mine');
      def.update = [{ id: 'lift', module: 'lift.glsl' }, ...def.update];
      const lifted = serializeEffectFile(def);

      // the effect file is what the document holds, only its module broke: nothing is overwritten
      const a = setup({ compile: true });
      a.disk.set('lift.glsl', mod('1.0'));
      a.disk.set('mine.vfx.json', lifted);
      await loadVfxDocs(a.docs);
      a.disk.set('lift.glsl', mod('nope'));
      await vfxFileChanged(a.docs, 'lift.glsl', mod('nope'));
      expect(a.docs.files.get('mine')!.problems).not.toEqual([]);
      const drop = { op: 'remove' as const, path: ['update', 'lift'] };
      expect((await applyVfxOps(a.docs, 'mine', [drop])).status).toBe('applied');
      expect(a.docs.files.get('mine')!.problems).toEqual([]);

      // the outside text names a broken module: refused, and taken over once the module compiles
      const b = setup({ compile: true });
      await loadVfxDocs(b.docs);
      expect(b.disk.get('mine.vfx.json')).toBe(plain);
      b.disk.set('lift.glsl', mod('nope'));
      b.disk.set('mine.vfx.json', lifted);
      await vfxFileChanged(b.docs, 'mine.vfx.json', lifted);
      await expect(applyVfxOps(b.docs, 'mine', [setLifeMax])).rejects.toThrow(/lift\.glsl:5:/);
      b.disk.set('lift.glsl', mod('1.0'));
      expect(await vfxFileChanged(b.docs, 'lift.glsl', mod('1.0'))).toHaveLength(1);
      expect(b.docs.files.get('mine')!.problems).toEqual([]);
      expect(vfxDocModuleFilesOf(b.docs, 'mine')).toEqual(['lift.glsl']);
      expect((await applyVfxOps(b.docs, 'mine', [setLifeMax])).status).toBe('applied');
      expect(b.disk.get('mine.vfx.json')).toContain('lift.glsl');
    },
  );

  it.skipIf(!existsSync(wasmEntryPath))(
    'DA2: a module that compiles does not make an effect editable whose own file is still invalid',
    async () => {
      const { docs, disk, rebuilds } = setup({ compile: true });
      const mod = `/* rr-module
{ "reads": ["particle.velocity"], "writes": ["particle.velocity"] }
*/
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime) {
    particle.velocity.y += deltaTime;
}
`;
      const def = effectTemplate('mine');
      def.update = [{ id: 'lift', module: 'lift.glsl' }, ...def.update];
      disk.set('lift.glsl', mod);
      disk.set('mine.vfx.json', serializeEffectFile(def));
      await loadVfxDocs(docs);
      disk.set('mine.vfx.json', '{ nope');
      await vfxFileChanged(docs, 'mine.vfx.json', '{ nope');
      await vfxFileChanged(docs, 'lift.glsl', mod);
      expect(rebuilds).toHaveLength(1); // the lanes follow the module as before
      expect(docs.files.get('mine')!.problems[0]).toMatch(/not JSON/);
      await expect(applyVfxOps(docs, 'mine', [setLifeMax])).rejects.toThrow(/not JSON/);
      expect(disk.get('mine.vfx.json')).toBe('{ nope');
    },
  );

  it('F8: two reads of one effect at once take the file in once (one notice, no undo step)', async () => {
    const { docs } = setup();
    const seen: VfxDocChange[] = [];
    subscribeVfxDocs(docs, (c) => seen.push(c));
    await Promise.all([readVfxDoc(docs, 'mine'), readVfxDoc(docs, 'mine')]);
    expect(seen.map((c) => c.name)).toEqual(['mine']);
    expect(docs.files.get('mine')!.history!.undo).toHaveLength(0);
  });
});

describe('G-R1 F6: a staged rebuild does not hold the effect queue', () => {
  it('apply is noticed at once, the next edit runs while the lanes wait, the answer and build follow the swap', async () => {
    const { docs } = setup();
    await loadVfxDocs(docs);
    const waits: ((v: VfxLaneRebuild[]) => void)[] = [];
    let rev = 0;
    Object.assign(docs.deps, {
      rebuild: async (): Promise<VfxLaneRebuild[]> => [
        { lane: 'a', revision: ++rev, status: 'staged' },
      ],
      whenLive: (lanes: VfxLaneRebuild[]) =>
        new Promise<VfxLaneRebuild[]>((res) =>
          waits.push(() => res(lanes.map((l) => ({ ...l, status: 'applied' as const })))),
        ),
    });
    const seen: VfxDocChange[] = [];
    subscribeVfxDocs(docs, (c) => seen.push(c));
    const first = applyVfxOps(docs, 'mine', [setLifeMax], 'one');
    await expect.poll(() => waits.length).toBe(1);
    expect(seen).toHaveLength(1);
    expect(docs.files.get('mine')!.build).toMatchObject({ status: 'staged', revision: 1 });
    // the next edit is not held by the first one's wait
    const second = applyVfxOps(docs, 'mine', [{ ...setLifeMax, value: 0.25 }], 'two');
    await expect.poll(() => waits.length).toBe(2);
    expect(docs.files.get('mine')!.history!.undo.map((s) => s.label)).toEqual(['one', 'two']);
    waits[0]!([]);
    expect(await first).toMatchObject({ status: 'applied', revision: 1 });
    // a newer build is not overwritten by the older edit's swap
    expect(docs.files.get('mine')!.build).toMatchObject({ status: 'staged', revision: 2 });
    waits[1]!([]);
    expect(await second).toMatchObject({ status: 'applied', revision: 2 });
    expect(docs.files.get('mine')!.build).toMatchObject({ status: 'applied', revision: 2 });
    expect(seen.length).toBe(3);
  });
});

describe('MS1: an effect is saved with a compare', () => {
  const outside = (capacity: number) =>
    serializeEffectFile({ ...effectTemplate('mine'), capacity });
  const docNow = (docs: ReturnType<typeof setup>['docs']) =>
    docs.files.get('mine')!.history!.doc as EffectDef;

  it('apply over an outside change nobody reported: refused, the outside text taken over; the repeat goes on top of it', async () => {
    const { docs, disk, rebuilds } = setup();
    await loadVfxDocs(docs);
    disk.set('mine.vfx.json', outside(1234));
    await expect(applyVfxOps(docs, 'mine', [setLifeMax])).rejects.toMatchObject({
      message: expect.stringMatching(/^vfx\/mine\.vfx\.json changed outside the app/),
      apiError: { code: 'busy', data: { reason: 'conflict' } },
    });
    expect(disk.get('mine.vfx.json')).toBe(outside(1234));
    expect(docNow(docs).capacity).toBe(1234);
    expect(docs.files.get('mine')!.history!.undo.map((s) => s.kind)).toEqual(['takeover']);
    expect(rebuilds.map((r) => r[1].capacity)).toEqual([1234]);
    // main's report of the same text comes later: nothing new
    const rev = docs.rev;
    await vfxFileChanged(docs, 'mine.vfx.json', outside(1234));
    expect(docs.rev).toBe(rev);
    expect(rebuilds).toHaveLength(1);
    expect((await applyVfxOps(docs, 'mine', [setLifeMax])).status).toBe('applied');
    expect(JSON.parse(disk.get('mine.vfx.json')!)).toMatchObject({ capacity: 1234 });
    expect(docNow(docs).initialize.find((m) => m.id === 'life')!.params!['max']).toBe(0.5);
  });

  it('undo and redo are refused the same way', async () => {
    for (const dir of ['undo', 'redo'] as const) {
      const { docs, disk } = setup();
      await loadVfxDocs(docs);
      await applyVfxOps(docs, 'mine', [setLifeMax]);
      if (dir === 'redo') await undoVfxDoc(docs, 'mine');
      disk.set('mine.vfx.json', outside(1234));
      const step = dir === 'undo' ? undoVfxDoc : redoVfxDoc;
      await expect(step(docs, 'mine')).rejects.toMatchObject({
        apiError: { code: 'busy' },
      });
      expect(disk.get('mine.vfx.json')).toBe(outside(1234));
      expect(docNow(docs).capacity).toBe(1234);
    }
  });

  it('an outside text that is no valid effect: refused, its problems shown, the lanes keep running', async () => {
    const { docs, disk, rebuilds } = setup();
    await loadVfxDocs(docs);
    disk.set('mine.vfx.json', '{ nope');
    await expect(applyVfxOps(docs, 'mine', [setLifeMax])).rejects.toMatchObject({
      apiError: { code: 'busy' },
    });
    expect(disk.get('mine.vfx.json')).toBe('{ nope');
    expect(docs.files.get('mine')!.problems[0]).toMatch(/not JSON/);
    expect(rebuilds).toEqual([]);
  });

  it('a file deleted outside: refused, and the effect is gone until its file is back', async () => {
    const { docs, disk } = setup();
    await loadVfxDocs(docs);
    disk.delete('mine.vfx.json');
    await expect(applyVfxOps(docs, 'mine', [setLifeMax])).rejects.toMatchObject({
      apiError: { code: 'busy' },
      message: expect.stringContaining('was deleted outside the app'),
    });
    expect(disk.has('mine.vfx.json')).toBe(false);
    expect(docs.files.has('mine')).toBe(false);
    disk.set('mine.vfx.json', outside(1234));
    await loadVfxDocs(docs);
    expect(docNow(docs).capacity).toBe(1234);
  });

  it('VS1: an effect whose file was deleted or renamed leaves the list; its name is free again', async () => {
    const { docs, disk } = setup();
    await loadVfxDocs(docs);
    const text = disk.get('mine.vfx.json')!;
    disk.delete('mine.vfx.json');
    const changes: VfxDocChange[] = [];
    subscribeVfxDocs(docs, (c) => changes.push(c));
    expect(await loadVfxDocs(docs)).toEqual(['broken']);
    expect([...docs.files.keys()]).toEqual(['broken']);
    expect(changes.map((c) => c.name)).toEqual(['mine']);
    await createVfxDoc(docs, 'mine');
    expect(docs.files.get('mine')!.history!.undo).toEqual([]);
    // renamed outside: only the new name stays
    disk.delete('mine.vfx.json');
    disk.set('other.vfx.json', text.replace('"mine"', '"other"'));
    await loadVfxDocs(docs);
    expect([...docs.files.keys()].sort()).toEqual(['broken', 'other']);
  });

  it('VS1: a list read before an effect was created does not drop it', async () => {
    const { docs } = setup();
    await loadVfxDocs(docs);
    await Promise.all([createVfxDoc(docs, 'fresh'), loadVfxDocs(docs), loadVfxDocs(docs)]);
    const list = docs.deps.sketch.list;
    const old = await list('vfx');
    await createVfxDoc(docs, 'later');
    let calls = 0;
    docs.deps.sketch.list = async (dir) => (calls++ === 0 ? old : list(dir));
    await loadVfxDocs(docs);
    expect([...docs.files.keys()].sort()).toEqual(['broken', 'fresh', 'later', 'mine']);
  });

  it('quick edits and undos in a row never refuse each other', async () => {
    const { docs, disk } = setup();
    await loadVfxDocs(docs);
    const original = disk.get('mine.vfx.json');
    await Promise.all([
      applyVfxOps(docs, 'mine', [setLifeMax]),
      applyVfxOps(docs, 'mine', [{ ...setLifeMax, value: 0.25 }]),
      undoVfxDoc(docs, 'mine'),
      redoVfxDoc(docs, 'mine'),
      undoVfxDoc(docs, 'mine'),
      undoVfxDoc(docs, 'mine'),
    ]);
    expect(disk.get('mine.vfx.json')).toBe(original);
  });

  it('a report that waited behind an edit does not put its older text back', async () => {
    const { docs, disk } = setup();
    await loadVfxDocs(docs);
    disk.set('mine.vfx.json', outside(1234));
    await expect(applyVfxOps(docs, 'mine', [setLifeMax])).rejects.toThrow();
    const again = applyVfxOps(docs, 'mine', [setLifeMax]);
    const report = vfxFileChanged(docs, 'mine.vfx.json', outside(1234));
    await again;
    await report;
    expect(docNow(docs)).toEqual(JSON.parse(disk.get('mine.vfx.json')!));
    expect(docNow(docs).initialize.find((m) => m.id === 'life')!.params!['max']).toBe(0.5);
  });
});

describe.skipIf(!existsSync(wasmEntryPath))('VS1: an applied module text that is not saved', () => {
  const mod = (k: string, params = '', args = '') => `/* rr-module
{ "reads": ["particle.velocity"], "writes": ["particle.velocity"]${params} }
*/
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime${args}) {
    particle.velocity.y += ${k} * deltaTime;
}
`;
  const A = mod('1.0');
  const B = mod(
    'gain',
    ', "params": {"gain": {"type": "float", "default": 2, "doc": "Gain."}}',
    ', float gain',
  );
  const setGain = { op: 'set' as const, path: ['update', 'lift', 'params'], value: { gain: 3 } };

  async function opened() {
    const s = setup({ compile: true });
    s.disk.set('lift.glsl', A);
    const def = effectTemplate('mine');
    def.update = [{ id: 'lift', module: 'lift.glsl' }, ...def.update];
    s.disk.set('mine.vfx.json', serializeEffectFile(def));
    await loadVfxDocs(s.docs);
    const source = () => s.docs.files.get('mine')!.modules.get('lift')!.source;
    return { ...s, source };
  }

  it('stays in use for edits and undo; a param only it declares is accepted with a warning', async () => {
    const { docs, disk, source } = await opened();
    expect((await applyModuleText(docs, 'lift.glsl', B)).errors).toEqual([]);
    const other = await applyVfxOps(docs, 'mine', [setLifeMax]);
    expect(other).toMatchObject({ status: 'applied' });
    expect(other.warnings.join()).not.toMatch(/lift\.glsl/);
    expect(source()).toBe(B);
    const checked = await checkVfxOps(docs, 'mine', [setGain]);
    expect(checked.ok).toBe(true);
    expect(checked.warnings.join()).toMatch(/vfx\/lift\.glsl is applied but not saved/);
    const r = await applyVfxOps(docs, 'mine', [setGain]);
    expect(r.status).toBe('applied');
    expect(r.warnings.join()).toMatch(/vfx\/lift\.glsl is applied but not saved.*gain/);
    expect((await undoVfxDoc(docs, 'mine'))!.warnings.join()).not.toMatch(/lift\.glsl/);
    expect(source()).toBe(B);
    expect(disk.get('lift.glsl')).toBe(A);
  });

  it('a save ends it: the file counts again, without a warning', async () => {
    const { docs, disk, source } = await opened();
    await applyModuleText(docs, 'lift.glsl', B);
    disk.set('lift.glsl', B); // the editor's save: not reported to this window
    const r = await applyVfxOps(docs, 'mine', [setGain]);
    expect(r).toMatchObject({ status: 'applied' });
    expect(r.warnings.join()).not.toMatch(/lift\.glsl/);
    const C = B.replace('gain *', '2.0 * gain *');
    disk.set('lift.glsl', C);
    await vfxFileChanged(docs, 'lift.glsl', C);
    expect(source()).toBe(C);
  });

  it('a change outside ends it; a late report of the text it was applied over does not', async () => {
    const { docs, disk, source } = await opened();
    await applyModuleText(docs, 'lift.glsl', B);
    await vfxFileChanged(docs, 'lift.glsl', A);
    expect(source()).toBe(B);
    const C = mod('5.0');
    disk.set('lift.glsl', C);
    await vfxFileChanged(docs, 'lift.glsl', C);
    expect(source()).toBe(C);
    disk.set('lift.glsl', A); // back to the text it was applied over
    await vfxFileChanged(docs, 'lift.glsl', A);
    expect(source()).toBe(A);
  });

  it('a text whose lanes fail to build is not kept', async () => {
    const s = setup({ compile: true, fail: true });
    s.disk.set('lift.glsl', A);
    const def = effectTemplate('mine');
    def.update = [{ id: 'lift', module: 'lift.glsl' }, ...def.update];
    s.disk.set('mine.vfx.json', serializeEffectFile(def));
    expect((await applyModuleText(s.docs, 'lift.glsl', B)).errors).not.toEqual([]);
    expect(s.docs.deps.applied!.size).toBe(0);
  });

  it('a text that does not compile is not kept; applying the saved text ends it', async () => {
    const { docs, source } = await opened();
    await applyModuleText(docs, 'lift.glsl', B);
    expect((await applyModuleText(docs, 'lift.glsl', mod('nope'))).errors).not.toEqual([]);
    await applyVfxOps(docs, 'mine', [setLifeMax]);
    expect(source()).toBe(B);
    await applyModuleText(docs, 'lift.glsl', A);
    await undoVfxDoc(docs, 'mine');
    expect(source()).toBe(A);
    expect(docs.deps.applied!.size).toBe(0);
  });
});
