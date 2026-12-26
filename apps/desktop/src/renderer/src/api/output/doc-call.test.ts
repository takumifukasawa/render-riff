// M3b: `doc.call` / `doc.changed` over the engine port, with the real `material.*` functions, the
// running materials, the real shader compiler and a folder in memory.
import { existsSync } from 'node:fs';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { sceneMaterialIds, type Entity } from '@render-riff/scene';
import { testEntity } from '@render-riff/scene/src/test-builders';
import { loadShaderCompiler, wasmEntryPath } from '@render-riff/shader-compiler-wasm';
import type { MaterialGetResult } from '../../../../shared/api/methods-material';
import type { FolderChange, SketchApi } from '../../../../shared/preload-api';
import { engineDocChanges, engineDocIo } from '../../doc-edit/engine-io';
import {
  beginDocDrag,
  connectDocEdit,
  createDocEditStore,
  endDocDrag,
  moveDocDrag,
  openDocEdit,
  shownDocValue,
  stepDocEdit,
  type DocValue,
} from '../../doc-edit/store';
import {
  applyMaterial,
  createMaterials,
  frameMaterials,
  syncMaterials,
  watchMaterials,
} from '../../host/material-files';
import {
  createEngineClient,
  createEngineEndpoint,
  createInProcessPorts,
} from '../../host/transport';
import { renameProjectDoc } from '../../host/doc-rename';
import { runDocCall, serveDocCalls } from './doc-call';
import { createMaterialDocs, materialApply, materialGet } from './material';
import {
  compileWith,
  createDocDisk,
  fakeDevice,
  GPU_GLOBALS,
  setOp,
} from './testing/shader-docs-kit';

const file = (id: string, rest: Record<string, unknown> = {}) =>
  `${JSON.stringify({ version: 1, id, ...rest }, null, 2)}\n`;
const glsl = (param: string) =>
  `/* rr-material {"params": {"${param}": {"type": "float", "default": 0.2, "doc": "x"}}} */
Surface surface(Surface s, float ${param}) { s.albedo *= ${param}; return s; }`;
const mesh = (material: string): Entity =>
  testEntity({ id: 'm', name: 'M', role: 'mesh', sub: 'cube', data: { material } });

let sc: ReturnType<typeof loadShaderCompiler>;
beforeAll(() => {
  if (!existsSync(wasmEntryPath)) throw new Error('build the wasm first: npm run build:wasm');
  for (const [name, v] of Object.entries(GPU_GLOBALS)) vi.stubGlobal(name, v);
  sc = loadShaderCompiler(wasmEntryPath);
});

function setup(files: Record<string, string>, used?: string) {
  const { disk, sketch: base } = createDocDisk(files);
  const watchers = new Set<(c: FolderChange) => void>();
  const sketch: SketchApi = {
    ...base,
    watchFolder: (folder, on) => {
      watchers.add(on.onChange);
      const off = base.watchFolder(folder, on);
      return () => {
        watchers.delete(on.onChange);
        off();
      };
    },
  };
  const endpoint = createEngineEndpoint();
  const client = () => {
    const [ui, engine] = createInProcessPorts();
    endpoint.connect(engine);
    return createEngineClient(ui);
  };
  const compile = compileWith(sc);
  const device = fakeDevice();
  const m = createMaterials({
    device: () => device,
    acquire: async () => device,
    compile,
    onDiagnostics: () => {},
    sketch,
    ready: async () => {},
    hasSource: () => false,
    appliedText: () => undefined,
    onChange: (now) => endpoint.emit({ type: 'material.files', ...now }),
  });
  watchMaterials(m);
  const entities = used === undefined ? [] : [mesh(used)];
  syncMaterials(m, sceneMaterialIds(entities));
  const docs = createMaterialDocs({
    sketch,
    compile,
    materials: () => m,
    entities: () => entities,
    waitMs: 300,
  });
  const end = serveDocCalls({
    endpoint,
    events: client(),
    sketch,
    docs: { material: docs, post: null },
  });
  const editor = client();
  const heard: string[] = [];
  editor.on('doc.changed', (e) => void heard.push(`${e.api} ${e.name}`));
  const drawing = async <T>(until: () => T | Promise<T>): Promise<T> => {
    const timer = setInterval(() => frameMaterials(m), 1);
    try {
      return await until();
    } finally {
      clearInterval(timer);
    }
  };
  return {
    m,
    docs,
    disk,
    watchers,
    editor,
    heard,
    end,
    drawing,
    settled: () => drawing(() => new Promise((r) => setTimeout(r, 40))),
    outside: (name: string, text: string | null) => {
      const kind = text === null ? 'removed' : disk.has(name) ? 'changed' : 'added';
      if (text === null) disk.delete(name);
      else disk.set(name, text);
      for (const w of [...watchers])
        w({
          folder: 'materials',
          file: name,
          kind,
          ...(text === null ? {} : { text }),
        } as FolderChange);
    },
  };
}

describe('doc.call / doc.changed (M3b)', () => {
  it('apply over the port: the file has it, one notice after it finished, the external API sees it', async () => {
    const t = setup({ 'a.material.json': file('a', { values: { roughness: 0.5 } }) }, 'a');
    const call = engineDocIo(t.editor, 'material');
    expect(await call.get('a')).toMatchObject({ ok: true, result: { values: { roughness: 0.5 } } });
    expect(t.heard).toEqual([]); // a first read is no change
    const ops = [{ op: 'set' as const, path: ['values', 'roughness'], value: 0.8 }];
    expect(await t.drawing(() => call.apply('a', ops, 'Set roughness'))).toMatchObject({
      ok: true,
      result: { status: 'applied', opCount: 1 },
    });
    expect(JSON.parse(t.disk.get('a.material.json')!)).toMatchObject({
      values: { roughness: 0.8 },
    });
    expect(t.heard).toEqual(['material a']);
    expect(await materialGet(t.docs, { name: 'a' })).toMatchObject({
      canUndo: true,
      undoLabel: 'Set roughness',
      build: { status: 'applied' },
    });
    // the external API's edit, and the steps
    await t.drawing(() =>
      materialApply(t.docs, { name: 'a', ops: [setOp(['values', 'metallic'], 1)] }),
    );
    await t.drawing(() => call.undo('a'));
    await t.drawing(() => call.redo('a'));
    expect(t.heard).toHaveLength(4);
    // ops that change nothing are no change
    const test = [{ op: 'test' as const, path: ['id'], value: 'a' }];
    await t.drawing(() => call.apply('a', test, 'Test'));
    expect(t.heard).toHaveLength(4);
  });

  it('errors are data: a bad op, an unknown method or api, no documents', async () => {
    const t = setup({ 'a.material.json': file('a') });
    expect(await engineDocIo(t.editor, 'material').apply('a', [], 'x')).toMatchObject({
      ok: false,
      error: { code: 'invalid', data: { path: ['ops'] } },
    });
    const src = { material: t.docs, post: null };
    expect(await runDocCall(src, 'material', 'toString', {})).toMatchObject({
      ok: false,
      error: { code: 'invalid', data: { path: ['method'] } },
    });
    expect(await runDocCall(src, 'nope', 'get', {})).toMatchObject({
      ok: false,
      error: { code: 'invalid', data: { path: ['api'] } },
    });
    expect(await runDocCall({ material: null, post: null }, 'material', 'list', {})).toMatchObject({
      ok: false,
      error: { code: 'noOutput' },
    });
  });

  it('create, and outside: changed, added, renamed, deleted, of materials no mesh uses', async () => {
    const t = setup({ 'a.material.json': file('a') });
    await t.drawing(() =>
      t.editor.request('doc.call', { api: 'material', method: 'create', params: { name: 'b' } }),
    );
    expect(t.heard.splice(0)).toEqual(['material b']);
    t.outside('a.material.json', file('a', { values: { roughness: 1 } }));
    await t.settled();
    expect(t.heard.splice(0)).toEqual(['material a']);
    t.outside('a.material.json', null);
    t.outside('c.material.json', file('c'));
    await t.settled();
    expect(t.heard.splice(0).sort()).toEqual(['material a', 'material c']);
    // a call that saw the change first told of it: not twice
    t.disk.set('c.material.json', file('c', { values: { roughness: 1 } }));
    await materialGet(t.docs, { name: 'c' });
    t.outside('c.material.json', file('c', { values: { roughness: 1 } }));
    await t.settled();
    expect(t.heard).toEqual(['material c']);
    t.end();
    t.outside('c.material.json', null);
    await t.settled();
    expect(t.heard).toHaveLength(1);
    expect(t.watchers.size).toBe(1); // the running materials' own
  });

  it('its GLSL file: an outside edit (used or not), and a text applied from the Code tab', async () => {
    const files = {
      'a.material.json': file('a', { shader: 's.glsl' }),
      'b.material.json': file('b', { shader: 's.glsl' }),
      'c.material.json': file('c'),
      's.glsl': glsl('one'),
    };
    const params = async (t: ReturnType<typeof setup>, name: string) =>
      (await materialGet(t.docs, { name })).params?.map((p) => p.name);
    const t = setup(files, 'a');
    await t.settled();
    t.heard.length = 0;
    t.outside('s.glsl', glsl('two'));
    await t.settled();
    expect([...new Set(t.heard.splice(0))].sort()).toEqual(['material a', 'material b']);
    expect([await params(t, 'a'), await params(t, 'b')]).toEqual([['two'], ['two']]);
    await t.drawing(() => applyMaterial(t.m, 'material.s', glsl('three')));
    await t.settled();
    expect(t.heard).toEqual(['material a']); // drawn with it, not saved
    expect(await params(t, 'a')).toEqual(['three']);
  });

  it('C4: a GLSL error that comes or goes with the declaration unchanged; nothing else is told', async () => {
    const files = {
      'a.material.json': file('a', { shader: 's.glsl' }),
      'c.material.json': file('c'),
      's.glsl': glsl('one'),
    };
    const t = setup(files, 'a');
    await t.settled();
    t.heard.length = 0;
    /** What the editor reads when it is told. */
    const read: { state: string; problems: string[] }[] = [];
    t.editor.on('doc.changed', async (e) => {
      const { state, problems } = await materialGet(t.docs, { name: e.name });
      read.push({ state, problems });
    });
    const apply = async (text: string) => {
      read.length = 0;
      await t.drawing(() => applyMaterial(t.m, 'material.s', text));
      await t.settled();
      return t.heard.splice(0);
    };
    const broken = (name: string) =>
      glsl('one').replace('return s;', `s.albedo *= ${name}; return s;`);
    expect(await apply(broken('nope'))).toEqual(['material a']);
    expect(read.at(-1)).toMatchObject({ state: 'failed' });
    expect(read.at(-1)!.problems.join()).toContain('nope');
    expect(await apply(broken('nope'))).toEqual([]); // the same error again
    expect(await apply(broken('other'))).toEqual(['material a']);
    expect(read.at(-1)!.problems.join()).toContain('other');
    expect(await apply(glsl('one'))).toEqual(['material a']);
    expect(read.at(-1)).toEqual({ state: 'ready', problems: [] });
    expect(await apply(`${glsl('one')}\n// only a comment`)).toEqual([]);
  });

  it.each(['before', 'after'] as const)(
    'M4R: a rename told %s the folder watch: undo and redo go on under the new name',
    async (when) => {
      const t = setup({ 'a.material.json': file('a', { values: { roughness: 0.5 } }) });
      const run = (method: string, params: unknown) =>
        t.drawing(() => runDocCall({ material: t.docs, post: null }, 'material', method, params));
      const edit = (name: string, v: number) =>
        run('apply', { name, ops: [setOp(['values', 'roughness'], v)], label: `to ${v}` });
      await edit('a', 0.6);
      await edit('a', 0.7);
      await run('undo', { name: 'a' });
      const rename = () =>
        renameProjectDoc(
          { material: t.docs, post: null, materials: () => t.m, passes: () => null },
          { from: 'materials/a.material.json', to: 'materials/b.material.json' },
        );
      const text = file('b', { values: { roughness: 0.6 } });
      if (when === 'before') {
        t.disk.delete('a.material.json');
        t.disk.set('b.material.json', text);
        expect(await rename()).toEqual({ steps: true });
      } else {
        t.outside('a.material.json', null);
        // main moves the file first, then writes the new id into it
        t.outside('b.material.json', file('a', { values: { roughness: 0.6 } }));
        await t.settled();
        t.outside('b.material.json', text);
        await t.settled();
        expect(await rename()).toEqual({ steps: true });
      }
      expect(t.heard).toContain('material b');
      const now = () => JSON.parse(t.disk.get('b.material.json')!) as unknown;
      const is = (roughness: number) => ({ version: 1, id: 'b', values: { roughness } });
      const get = async () => (await materialGet(t.docs, { name: 'b' })) as unknown;
      expect(await get()).toMatchObject({ canUndo: true, canRedo: true, undoLabel: 'to 0.6' });
      await run('undo', { name: 'b' });
      expect(now()).toEqual(is(0.5));
      await run('redo', { name: 'b' });
      await run('redo', { name: 'b' });
      expect(now()).toEqual(is(0.7));
      await edit('b', 0.8);
      await run('undo', { name: 'b' });
      expect(now()).toEqual(is(0.7));
      expect(t.disk.has('a.material.json')).toBe(false);
      t.outside('a.material.json', file('a'));
      expect(await materialGet(t.docs, { name: 'a' })).toMatchObject({ canUndo: false });
    },
  );

  it.each(['before', 'after'] as const)(
    'M4U: an image renamed, told %s the folder watch: undo and redo of the material name the new one',
    async (when) => {
      const t = setup({ 'a.material.json': file('a'), 'b.material.json': file('b') });
      const run = (method: string, params: unknown) =>
        t.drawing(() => runDocCall({ material: t.docs, post: null }, 'material', method, params));
      const edit = (label: string, path: string[], value: unknown) =>
        run('apply', { name: 'a', ops: [setOp(path, value)], label });
      await run('get', { name: 'b' });
      await edit('color', ['textures'], { color: 'old.png' });
      await edit('other', ['textures', 'color'], 'other.png');
      await edit('both', ['textures'], { color: 'old.png', roughness: 'old.png' });
      await edit('rough', ['values'], { roughness: 0.2 });
      await run('undo', { name: 'a' });
      const text = file('a', { textures: { color: 'new.png', roughness: 'new.png' } });
      const rename = () =>
        renameProjectDoc(
          { material: t.docs, post: null, materials: () => t.m, passes: () => null },
          { from: 'textures/old.png', to: 'textures/new.png' },
        );
      if (when === 'before') t.disk.set('a.material.json', text);
      else {
        t.outside('a.material.json', text);
        await t.settled();
      }
      expect(await rename()).toEqual({ steps: true });
      const got = (await materialGet(t.docs, { name: 'a' })) as unknown;
      expect(got).toMatchObject({ canUndo: true, undoLabel: 'both', redoLabel: 'rough' });
      const now = () =>
        (JSON.parse(t.disk.get('a.material.json')!) as { textures?: unknown }).textures;
      await run('undo', { name: 'a' });
      expect(now()).toEqual({ color: 'other.png' });
      await run('undo', { name: 'a' });
      expect(now()).toEqual({ color: 'new.png' });
      for (let i = 0; i < 3; i++) await run('redo', { name: 'a' });
      expect(now()).toEqual({ color: 'new.png', roughness: 'new.png' });
      expect(await materialGet(t.docs, { name: 'a' })).toMatchObject({ canRedo: false });
      expect(await materialGet(t.docs, { name: 'b' })).toMatchObject({ canUndo: false });
    },
  );

  it('the edit store on the port: drag, save, undo, an outside edit', async () => {
    const t = setup({ 'a.material.json': file('a', { values: { roughness: 0.5 } }) }, 'a');
    const none = () => {};
    const s = createDocEditStore<MaterialGetResult>(
      {
        read: (c, field) => c.values?.[field] as DocValue | undefined,
        edit: (field, value) => ({
          field,
          value,
          label: `Set ${field}`,
          ops: () => [{ op: 'set', path: ['values', field], value }],
        }),
      },
      engineDocIo(t.editor, 'material'),
      { begin: none, move: none, end: none, cancel: none },
    );
    connectDocEdit(s, {
      isShown: () => true,
      subscribeShown: () => none,
      subscribeLink: (cb) => {
        cb(true);
        return none;
      },
      subscribeChanged: engineDocChanges(t.editor, 'material'),
    });
    openDocEdit(s, 'a');
    await t.settled();
    const saved = () =>
      (JSON.parse(t.disk.get('a.material.json')!) as { values: Record<string, unknown> }).values;
    expect(beginDocDrag(s, 'roughness')).toBe(true);
    moveDocDrag(s, 0.6);
    moveDocDrag(s, 0.7);
    expect(await t.drawing(() => endDocDrag(s))).toBe(true);
    expect(saved()).toEqual({ roughness: 0.7 });
    expect(s.state).toMatchObject({ held: {}, copy: { canUndo: true } });
    expect(await t.drawing(() => stepDocEdit(s, 'undo'))).toBe(true);
    expect(saved()).toEqual({ roughness: 0.5 });
    expect(shownDocValue(s, 'roughness')).toBe(0.5);
    t.outside('a.material.json', file('a', { values: { roughness: 0.1 } }));
    await t.settled();
    expect(shownDocValue(s, 'roughness')).toBe(0.1);
  });
});
