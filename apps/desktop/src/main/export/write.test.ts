import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultScene, serializeSceneFile } from '@render-riff/scene';
import type { TimelineAsset } from '@render-riff/timeline';
import { EXPORT_MANIFEST_FILE, type ExportJson } from '../../shared/export/manifest';
import type { ExportWindowInfo } from '../../shared/export/report';
import { mainSceneRegistry } from '../scene-registry';
import { nodeExportFs } from './node-fs';
import {
  audioDecodeLines,
  copyVerified,
  effectModuleRefs,
  exportWebPlayer,
  importedModules,
  type ExportDeps,
  type ExportFs,
} from './write';

const PROJECT = '/vol7/proj';
const USER_DATA = '/vol7/appdata';
const PLAYER = '/app/player';
const OUT = '/vol7/out/demo';

/** An in-memory file system: files by absolute path, folders made by mkdir; every call is logged. */
function memFs(files: Record<string, string>) {
  const data = new Map(Object.entries(files));
  const dirs = new Set<string>();
  const log: string[] = [];
  const links = new Set<string>();
  const afterRead = new Map<string, () => void>();
  let failWrite: string | null = null;
  let failRename: string | null = null;
  const under = (dir: string) => [...data.keys()].filter((p) => p.startsWith(`${dir}/`));
  const dirExists = (dir: string) => dirs.has(dir) || under(dir).length > 0;
  const fs: ExportFs = {
    async listFiles(dir) {
      if (!dirExists(dir)) return null;
      return under(dir)
        .map((p) => p.slice(dir.length + 1))
        .sort();
    },
    async readText(path) {
      const t = data.get(path);
      if (t === undefined) throw new Error(`ENOENT ${path}`);
      afterRead.get(path)?.();
      afterRead.delete(path);
      return t;
    },
    async readBytes(path) {
      const t = await fs.readText(path);
      return new Uint8Array(Buffer.from(t, 'utf8'));
    },
    async writeBytes(path, bytes) {
      log.push(`write ${path}`);
      data.set(path, Buffer.from(bytes).toString('utf8'));
    },
    async isLink(path) {
      return links.has(path);
    },
    async info(path) {
      const t = await fs.readText(path);
      return { hash: createHash('sha256').update(t).digest('hex'), bytes: Buffer.byteLength(t) };
    },
    async writeFile(path, text) {
      log.push(`write ${path}`);
      if (failWrite !== null && path.endsWith(failWrite)) throw new Error('disk full');
      data.set(path, text);
    },
    async copyFile(from, to) {
      log.push(`copy ${to}`);
      data.set(to, await fs.readText(from));
    },
    async mkdir(path) {
      dirs.add(path);
    },
    async rename(from, to) {
      log.push(`rename ${from} -> ${to}`);
      if (failRename !== null && to.endsWith(failRename)) throw new Error('EBUSY');
      if (data.has(from)) {
        data.set(to, data.get(from)!);
        data.delete(from);
        return;
      }
      if (dirExists(to)) throw new Error(`EEXIST ${to}`);
      for (const p of under(from)) {
        data.set(`${to}${p.slice(from.length)}`, data.get(p)!);
        data.delete(p);
      }
      for (const d of [...dirs])
        if (d === from || d.startsWith(`${from}/`)) {
          dirs.delete(d);
          dirs.add(`${to}${d.slice(from.length)}`);
        }
    },
    async unlink(path) {
      log.push(`unlink ${path}`);
      if (!data.delete(path)) throw new Error(`ENOENT ${path}`);
    },
    async rmdir(path) {
      log.push(`rmdir ${path}`);
      if (under(path).length > 0) throw new Error(`ENOTEMPTY ${path}`);
      for (const d of [...dirs]) if (d === path || d.startsWith(`${path}/`)) dirs.delete(d);
    },
  };
  return {
    fs,
    data,
    log,
    links,
    afterRead,
    failOn: (suffix: string) => (failWrite = suffix),
    failRenameOn: (suffix: string | null) => (failRename = suffix),
    tree: (dir: string) =>
      under(dir)
        .map((p) => p.slice(dir.length + 1))
        .sort(),
  };
}

const effect = (id: string) => ({
  id,
  path: `vfx/${id}.vfx.json`,
  text: `${JSON.stringify({ id, update: [{ id: 'a', module: 'Gravity' }] })}\n`,
});

const info = (over: Partial<ExportWindowInfo> = {}): ExportWindowInfo => ({
  scene: 'main',
  shaders: {
    table: {
      'slot/fieldUpdate/abc': {
        kind: 'slot',
        id: 'fieldUpdate',
        source: 'field/f',
        text: 'fn x() {}',
        map: [],
      },
    },
    problems: [],
  },
  settings: {
    resolution: '720p',
    stage3: true,
    compiling: 0,
    limits: { maxStorageBufferBindingSize: 300 << 20 },
    functions: [
      { id: 'free-particles.acceleration', path: 'default/acceleration.glsl', defaultText: '' },
      {
        id: 'field.fieldUpdate',
        path: 'field/fieldUpdate.glsl',
        defaultText: 'void fieldUpdate() {}\n',
      },
    ],
    effects: ['pointcloud', 'trails', 'voxels', 'pointcloudAvoid'].map(effect),
  },
  ...over,
});

const projectFiles = (): Record<string, string> => ({
  [`${PROJECT}/scenes/main.scene.json`]: serializeSceneFile(defaultScene()),
  [`${PROJECT}/default/acceleration.glsl`]:
    'vec3 acceleration(vec3 p, vec3 v, float t) { return p; }\n',
  [`${PROJECT}/vfx/trails.vfx.json`]: '{"id":"trails","update":[]}\n',
  [`${PROJECT}/scripts/spin.ts`]: "import { K } from './util';\nexport const n: number = K;\n",
  [`${PROJECT}/scripts/util.ts`]: 'export const K = 1;\n',
  [`${PROJECT}/notes/private.txt`]: 'not exported',
  [`${PLAYER}/index.html`]:
    '<!doctype html><script type="module" src="./assets/index-1.js"></script>',
  [`${PLAYER}/assets/index-1.js`]: 'console.log(1)',
  [`${PLAYER}/rr/api/render-riff.js`]: 'export {}',
});

function setup(files: Record<string, string> = projectFiles()) {
  const m = memFs(files);
  const deps: ExportDeps = {
    fs: m.fs,
    projectDir: PROJECT,
    userDataDir: USER_DATA,
    playerDir: PLAYER,
    registry: mainSceneRegistry,
    functionFiles: async () => ({}),
    modules: () => ({ active: { 'render-riff': ['defineComponent'] }, inactive: [] }),
  };
  return { ...m, deps };
}

const manifestOf = (m: ReturnType<typeof memFs>, dir = OUT): ExportJson =>
  JSON.parse(m.data.get(`${dir}/${EXPORT_MANIFEST_FILE}`)!) as ExportJson;

describe('exportWebPlayer: check', () => {
  it('reports without writing anything', async () => {
    const s = setup();
    const before = new Map(s.data);
    const r = await exportWebPlayer(s.deps, info(), null);
    expect(r.problems).toMatchObject({
      scene: [],
      missing: [],
      refused: [],
      shaders: [],
      folder: null,
    });
    expect(r.ok).toBe(true);
    expect(r.written).toBeNull();
    expect(r.size.files).toBeGreaterThan(5);
    expect(r.warnings.join('\n')).toContain('readable by anyone');
    expect(s.data).toEqual(before);
    expect(s.log).toEqual([]);
  });

  it('a missing scene, a shader problem and a script problem are in the report', async () => {
    const s = setup();
    expect((await exportWebPlayer(s.deps, info({ scene: 'nope' }), null)).problems.scene).toEqual([
      'scenes/nope.scene.json: not found in the project',
    ]);
    const shaders = info({
      shaders: {
        table: {},
        problems: [
          {
            type: 'not-applied',
            functionId: 'post.grade',
            file: 'post/grade.glsl',
            message: 'differs',
          },
          {
            type: 'compile-failed',
            kind: 'slot',
            id: 'grade',
            source: 'post/grade.glsl',
            message: 'compile failed',
            diagnostics: [
              { line: 3, column: 1, message: 'unknown identifier', severity: 'error' },
            ] as never,
          },
        ],
      },
    });
    const r = await exportWebPlayer(s.deps, shaders, null);
    expect(r.ok).toBe(false);
    expect(r.problems.shaders).toEqual([
      { element: 'function post.grade', message: 'differs' },
      {
        element: 'shader slot/grade (post/grade.glsl)',
        message: 'compile failed; line 3: unknown identifier',
      },
    ]);
    s.data.set(`${PROJECT}/scripts/bad.ts`, "import _ from 'lodash';\n");
    const bad = await exportWebPlayer(s.deps, info(), null);
    expect(bad.ok).toBe(false);
    expect(bad.problems.scripts[0]).toMatchObject({ element: 'scripts/bad.ts:1' });
  });

  it('MS1: scripts the user declined stop it with one line that names the menu item', async () => {
    const s = setup();
    for (const modules of [s.deps.modules, () => null]) {
      const deps = { ...s.deps, modules, scriptsDenied: async () => true };
      const r = await exportWebPlayer(deps, info(), OUT);
      expect(r.ok).toBe(false);
      expect(r.problems.scripts).toHaveLength(1);
      expect(r.problems.scripts[0]!.message).toMatch(
        /not trusted.*File > Run Project Scripts\.\.\./,
      );
    }
    const asBefore = await exportWebPlayer(
      { ...s.deps, scriptsDenied: async () => false },
      info(),
      null,
    );
    expect(asBefore.problems.scripts).toEqual([]);
    // no scripts: nothing was declined
    for (const p of [...s.data.keys()]) if (p.startsWith(`${PROJECT}/scripts/`)) s.data.delete(p);
    const none = await exportWebPlayer(
      { ...s.deps, scriptsDenied: async () => true },
      info(),
      null,
    );
    expect(none.problems.scripts).toEqual([]);
  });

  it('PA1: says that files only a script assigns are not exported, names those it finds, and goes on', async () => {
    const s = setup();
    const material = (id: string) => JSON.stringify({ version: 1, id, values: {} });
    s.data.set(`${PROJECT}/materials/gold.material.json`, material('gold'));
    s.data.set(`${PROJECT}/materials/unused.material.json`, material('unused'));
    s.data.set(`${PROJECT}/sdf/blob.glsl`, 'float map(vec3 p) { return 1.0; }\n');
    // exported (a shipped effect the project has a copy of): not named
    s.data.set(
      `${PROJECT}/scripts/util.ts`,
      "export const K = 1;\nexport const M = ['gold', 'blob.glsl', 'trails'];\n",
    );
    const r = await exportWebPlayer(s.deps, info(), OUT);
    expect(r.ok, JSON.stringify(r.problems)).toBe(true);
    expect(r.written).not.toBeNull();
    const text = r.warnings.join('\n');
    expect(text).toMatch(/only a script assigns while it runs are not exported/);
    expect(text).toMatch(/materials\/gold\.material\.json is not exported.*scripts\/util\.ts/);
    expect(text).toMatch(/sdf\/blob\.glsl is not exported/);
    expect(text).not.toMatch(/unused|trails/);
    // no scripts: nothing to say
    for (const p of [...s.data.keys()]) if (p.startsWith(`${PROJECT}/scripts/`)) s.data.delete(p);
    const none = await exportWebPlayer(s.deps, info(), null);
    expect(none.warnings.join('\n')).not.toContain('only a script');
  });

  it('scripts that were never loaded, a missing player build and a player collision stop it', async () => {
    const s = setup();
    const r = await exportWebPlayer({ ...s.deps, modules: () => null }, info(), null);
    expect(r.problems.scripts[0]!.message).toContain('have not been loaded');
    const none = await exportWebPlayer({ ...s.deps, playerDir: '/nowhere' }, info(), null);
    expect(none.ok).toBe(false);
    expect(none.problems.player[0]).toContain('npm run build -w @render-riff/player');
    s.data.set(`${PLAYER}/shaders.json`, '{}');
    const clash = await exportWebPlayer(s.deps, info(), null);
    expect(clash.problems.player).toEqual([
      "the project's shaders.json collides with a file of the player",
    ]);
  });

  it('a secret in a script or a machine path in the shader table is refused', async () => {
    const s = setup();
    const key = ['AKIA', 'ABCDEFGHIJKLMNOP'].join('');
    s.data.set(`${PROJECT}/scripts/util.ts`, `export const K = '${key}';\n`);
    const r = await exportWebPlayer(s.deps, info(), null);
    expect(r.ok).toBe(false);
    expect(r.problems.refused.map((p) => p.path)).toEqual(['scripts/util.js']);
    const t = info();
    t.shaders.table['slot/fieldUpdate/abc']!.text = `// ${PROJECT}/field`;
    const r2 = await exportWebPlayer(setup().deps, t, null);
    expect(r2.problems.refused).toEqual([
      {
        element: 'the shader table',
        path: 'shaders.json',
        message: 'contains a folder path of this machine',
      },
    ]);
  });
});

describe('exportWebPlayer: write', () => {
  it('writes a new folder through a temp folder renamed into place', async () => {
    const s = setup();
    const r = await exportWebPlayer(s.deps, info(), OUT);
    expect(r.ok).toBe(true);
    expect(r.written).toEqual({ dir: OUT, files: s.tree(OUT).length });
    expect(s.tree(OUT)).toEqual([
      'assets/index-1.js',
      'default/acceleration.glsl',
      'export.json',
      'field/fieldUpdate.glsl',
      'index.html',
      'rr/api/render-riff.js',
      'scenes/main.scene.json',
      'scripts/spin.js',
      'scripts/util.js',
      'shaders.json',
      'vfx/pointcloud.vfx.json',
      'vfx/pointcloudAvoid.vfx.json',
      'vfx/trails.vfx.json',
      'vfx/voxels.vfx.json',
    ]);
    const tmp = '/vol7/out/.demo.rr-export.tmp';
    // every write went to the temp folder; the only thing done to the target is one rename
    expect(s.log.filter((l) => /^(write|copy) /.test(l)).every((l) => l.includes(`${tmp}/`))).toBe(
      true,
    );
    expect(s.log.filter((l) => l.includes(` ${OUT}`) || l.includes(`> ${OUT}`))).toEqual([
      `rename ${tmp} -> ${OUT}`,
    ]);
    expect(s.log.some((l) => l.startsWith('unlink') || l.startsWith('rmdir'))).toBe(false);
    // the project copy wins over the shipped effect; the shipped text fills the one the project lacks
    expect(s.data.get(`${OUT}/vfx/trails.vfx.json`)).toBe('{"id":"trails","update":[]}\n');
    expect(JSON.parse(s.data.get(`${OUT}/vfx/pointcloud.vfx.json`)!)).toMatchObject({
      id: 'pointcloud',
    });
    expect(s.data.get(`${OUT}/field/fieldUpdate.glsl`)).toBe('void fieldUpdate() {}\n');
    expect(s.data.get(`${OUT}/scripts/spin.js`)).toContain("from './util.js'");
    expect(JSON.parse(s.data.get(`${OUT}/shaders.json`)!)).toEqual({
      table: info().shaders.table,
      problems: [],
    });
    const m = manifestOf(s);
    expect(m).toMatchObject({
      format: 'render-riff.export',
      profile: 'webgpu-player',
      scene: 'main',
      resolution: '720p',
      limits: { maxStorageBufferBindingSize: 300 << 20 },
      functionFiles: {},
      scripts: ['scripts/spin.ts', 'scripts/util.ts'],
    });
    // export.json lists every other file of the folder
    expect(m.files.map((f) => f.path)).toEqual(s.tree(OUT).filter((p) => p !== 'export.json'));
    expect(m.files.find((f) => f.path === 'index.html')!.kind).toBe('player');
  });

  it('A6: no written file holds a folder path of this machine', async () => {
    const s = setup();
    await exportWebPlayer(s.deps, info(), OUT);
    for (const p of s.tree(OUT)) {
      const text = s.data.get(`${OUT}/${p}`)!;
      for (const local of [PROJECT, USER_DATA, PLAYER, OUT, '/vol7'])
        expect(text.includes(local), `${p} holds ${local}`).toBe(false);
    }
  });

  it('refuses a folder inside the project or the app data, a relative one, and a foreign folder', async () => {
    for (const dir of [`${PROJECT}/export`, PROJECT, `${USER_DATA}/x`, 'out/demo']) {
      const s = setup();
      const r = await exportWebPlayer(s.deps, info(), dir);
      expect(r.ok, dir).toBe(false);
      expect(r.problems.folder, dir).not.toBeNull();
      expect(s.log, dir).toEqual([]);
    }
    const s = setup({ ...projectFiles(), [`${OUT}/photo.jpg`]: 'mine' });
    const r = await exportWebPlayer(s.deps, info(), OUT);
    expect(r.problems.folder).toContain('not empty');
    expect(r.written).toBeNull();
    expect(s.tree(OUT)).toEqual(['photo.jpg']);
    expect(s.log).toEqual([]);
  });

  it('a problem stops the write: the folder is not touched', async () => {
    const s = setup();
    s.data.set(`${PROJECT}/scripts/bad.ts`, "import _ from 'lodash';\n");
    const r = await exportWebPlayer(s.deps, info(), OUT);
    expect(r.ok).toBe(false);
    expect(r.written).toBeNull();
    expect(s.tree(OUT)).toEqual([]);
    expect(s.log).toEqual([]);
  });

  it('exports again over a previous export: only its listed files go, the rest stays', async () => {
    const s = setup();
    await exportWebPlayer(s.deps, info(), OUT);
    // the user's own file in the folder, a script removed and a new player build since
    s.data.set(`${OUT}/CNAME`, 'example.org');
    s.data.delete(`${PROJECT}/scripts/spin.ts`);
    s.data.delete(`${PLAYER}/assets/index-1.js`);
    s.data.set(`${PLAYER}/assets/index-2.js`, 'console.log(2)');
    s.log.length = 0;
    const r = await exportWebPlayer(s.deps, info(), OUT);
    expect(r.ok).toBe(true);
    expect(s.tree(OUT)).toContain('CNAME');
    expect(s.tree(OUT)).toContain('assets/index-2.js');
    expect(s.tree(OUT)).not.toContain('assets/index-1.js');
    expect(s.tree(OUT)).not.toContain('scripts/spin.js');
    expect(s.log.filter((l) => l.startsWith('unlink')).sort()).toEqual([
      `unlink ${OUT}/assets/index-1.js`,
      `unlink ${OUT}/scripts/spin.js`,
    ]);
    // export.json is the last file moved in; no folder of the target is removed; the temp is gone
    const renames = s.log.filter((l) => l.startsWith('rename'));
    expect(renames.at(-1)).toContain(`-> ${OUT}/export.json`);
    expect(
      s.log.filter((l) => l.startsWith('rmdir')).every((l) => l.includes(`${OUT}/.rr-export.tmp`)),
    ).toBe(true);
    expect([...s.data.keys()].some((p) => p.includes('.rr-export'))).toBe(false);
    expect(manifestOf(s).files.map((f) => f.path)).not.toContain('CNAME');
  });

  it('never replaces a file the previous export did not write', async () => {
    const s = setup();
    await exportWebPlayer(s.deps, info(), OUT);
    s.data.set(`${OUT}/scripts/extra.js`, 'mine');
    s.data.set(`${PROJECT}/scripts/extra.ts`, 'export const E = 1;\n');
    s.log.length = 0;
    const r = await exportWebPlayer(s.deps, info(), OUT);
    expect(r.problems.folder).toBe(
      'the folder has scripts/extra.js, which the previous export did not write',
    );
    expect(s.data.get(`${OUT}/scripts/extra.js`)).toBe('mine');
    expect(s.log).toEqual([]);
  });

  it('a write error removes the temp folder file by file and leaves the target alone', async () => {
    const s = setup();
    s.failOn('shaders.json');
    await expect(exportWebPlayer(s.deps, info(), OUT)).rejects.toThrow(
      /could not write the export folder: disk full/,
    );
    expect(s.tree(OUT)).toEqual([]);
    expect([...s.data.keys()].some((p) => p.includes('.rr-export'))).toBe(false);
  });
});

describe('what the output has compiled', () => {
  it('a closed Stage 3 view or a running compile stops a write (the editor opens it first)', async () => {
    const closed = info();
    closed.settings.stage3 = false;
    closed.settings.compiling = 2;
    const r = await exportWebPlayer(setup().deps, closed, OUT);
    expect(r.ok).toBe(false);
    expect(r.written).toBeNull();
    expect(r.problems.shaders.map((p) => p.message)).toEqual([
      expect.stringContaining('Stage 3 view is not open'),
      '2 shader compile(s) are still running: export again in a moment',
    ]);
  });
  it('a check with Stage 3 closed is ok and says the export will open it (F6-11)', async () => {
    const closed = info();
    closed.settings.stage3 = false;
    const r = await exportWebPlayer(setup().deps, closed, null);
    expect(r.problems.shaders).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.notes.join('\n')).toContain('will open it by itself');
  });
});

describe('custom module files', () => {
  const withModule = (): Record<string, string> => ({
    ...projectFiles(),
    [`${PROJECT}/vfx/trails.vfx.json`]:
      '{"id":"trails","update":[{"id":"m","module":"swirl.glsl"}]}\n',
  });
  it('the module file an exported effect names is exported; it is no fit problem', async () => {
    const s = setup({ ...withModule(), [`${PROJECT}/vfx/swirl.glsl`]: 'void swirl() {}\n' });
    const r = await exportWebPlayer(s.deps, info(), OUT);
    expect(r.ok).toBe(true);
    expect(s.data.get(`${OUT}/vfx/swirl.glsl`)).toBe('void swirl() {}\n');
    expect(manifestOf(s).files.find((f) => f.path === 'vfx/swirl.glsl')!.kind).toBe('glsl');
    expect(r.fit.filter((f) => f.message.includes('swirl'))).toEqual([]);
  });
  it('a module file the project lacks is a warning', async () => {
    const r = await exportWebPlayer(setup(withModule()).deps, info(), null);
    expect(r.ok).toBe(true);
    expect(r.warnings.join('\n')).toContain('module file vfx/swirl.glsl is not in the project');
  });
  it('FU4: the free particles: the effect file only, its module is the function text; a secret stops it', async () => {
    const path = 'vfx/freeParticles.vfx.json';
    const text =
      '{"id":"freeParticles","update":[{"id":"acceleration","module":"freeParticlesAcceleration.glsl"}]}\n';
    const s = setup({ ...projectFiles(), [`${PROJECT}/${path}`]: text });
    const r = await exportWebPlayer(s.deps, info(), OUT);
    expect(r.ok).toBe(true);
    expect(s.data.get(`${OUT}/${path}`)).toBe(text);
    expect(manifestOf(s).files.find((f) => f.path === path)!.kind).toBe('effect');
    expect(r.warnings.join('\n')).not.toContain('freeParticlesAcceleration');
    const key = ['AKIA', 'ABCDEFGHIJKLMNOP'].join('');
    s.data.set(`${PROJECT}/${path}`, `{"id":"freeParticles","name":"${key}"}`);
    const bad = await exportWebPlayer(s.deps, info(), null);
    expect(bad.problems.refused.map((p) => p.path)).toEqual([path]);
  });
});

describe('VX1c: the free particles with other module files', () => {
  const path = 'vfx/freeParticles.vfx.json';
  const accel = { id: 'acceleration', module: 'freeParticlesAcceleration.glsl' };
  const run = async (update: object[]) => {
    const s = setup({
      ...projectFiles(),
      [`${PROJECT}/${path}`]: JSON.stringify({ id: 'freeParticles', update }),
      [`${PROJECT}/vfx/mark.glsl`]: 'void mark() {}\n',
      [`${PROJECT}/vfx/freeParticlesAcceleration.glsl`]: 'void accel() {}\n',
    });
    const r = await exportWebPlayer(s.deps, info(), OUT);
    expect(r.ok).toBe(true);
    return manifestOf(s)
      .files.map((f) => f.path)
      .filter((f) => f.startsWith('vfx/') && f.endsWith('.glsl'));
  };
  it('they are exported; the acceleration file only when another entry names it', async () => {
    expect(await run([accel, { id: 'mark', module: 'mark.glsl' }])).toEqual(['vfx/mark.glsl']);
    expect(await run([accel, { ...accel, id: 'again' }])).toEqual([
      'vfx/freeParticlesAcceleration.glsl',
    ]);
  });
});

describe('M2e: material files', () => {
  const withMaterials = (files: Record<string, string>) => {
    const scene = defaultScene();
    const mesh = (id: string, material: string) => ({
      id,
      name: id,
      parent: null,
      transform: { t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] },
      components: [{ id: 'c-mesh', type: 'mesh', data: { kind: 'cube', material } }],
    });
    scene.entities.push(mesh('box', 'red') as unknown as (typeof scene.entities)[number]);
    return setup({
      ...projectFiles(),
      [`${PROJECT}/scenes/main.scene.json`]: serializeSceneFile(scene),
      ...Object.fromEntries(
        Object.entries(files).map(([f, text]) => [`${PROJECT}/materials/${f}`, text]),
      ),
    });
  };
  const RED = '{"version": 1, "id": "red", "shader": "tint.glsl", "values": {"tint": [1, 0, 0]}}\n';
  const TINT = 'Surface surface(Surface s) { return s; }\n';

  it('writes the material and its GLSL file as they are', async () => {
    const s = withMaterials({ 'red.material.json': RED, 'tint.glsl': TINT, 'other.glsl': TINT });
    const r = await exportWebPlayer(s.deps, info(), OUT);
    expect(r.problems.missing).toEqual([]);
    expect(r.ok).toBe(true);
    expect(s.data.get(`${OUT}/materials/red.material.json`)).toBe(RED);
    expect(s.data.get(`${OUT}/materials/tint.glsl`)).toBe(TINT);
    expect(s.tree(`${OUT}/materials`)).toEqual(['red.material.json', 'tint.glsl']);
    expect(manifestOf(s).files.find((f) => f.path === 'materials/red.material.json')?.kind).toBe(
      'material',
    );
  });

  it('a material that does not parse stops the export with its reason; so does a secret', async () => {
    const bad = withMaterials({ 'red.material.json': '{"version": 1}' });
    const r = await exportWebPlayer(bad.deps, info(), OUT);
    expect(r.ok).toBe(false);
    expect(r.problems.missing).toHaveLength(1);
    expect(r.problems.missing[0]).toMatchObject({ path: 'materials/red.material.json' });
    expect(r.problems.missing[0]!.message).toContain('materials/red.material.json: ');
    expect(bad.log).toEqual([]);

    const key = ['sk', 'abcdefghijklmnopqrstuvwxyz0123'].join('-');
    const secret = withMaterials({ 'red.material.json': RED, 'tint.glsl': `// ${key}\n${TINT}` });
    const r2 = await exportWebPlayer(secret.deps, info(), OUT);
    expect(r2.problems.refused.map((p) => p.path)).toEqual(['materials/tint.glsl']);
  });
});

describe('M4X: materials of SDF objects and images', () => {
  // text that the secret scan refuses in a text file: an image is bytes, whatever they spell
  const IMAGE = `PNG ${['sk', 'abcdefghijklmnopqrstuvwxyz0123'].join('-')} ${'x'.repeat(2 * 1024 * 1024)}`;
  const project = (images: Record<string, string>) => {
    const scene = defaultScene();
    const ball = {
      ...{ id: 'ball', name: 'Ball', parent: null },
      transform: { t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] },
      components: [
        { id: 'c', type: 'sdf', data: { map: 'b.glsl', size: [1, 1, 1], material: 'wood' } },
      ],
    };
    scene.entities.push(ball as unknown as (typeof scene.entities)[number]);
    const wood = { version: 1, id: 'wood', textures: { color: 'w.png', roughness: 'r.png' } };
    return setup({
      ...projectFiles(),
      [`${PROJECT}/scenes/main.scene.json`]: serializeSceneFile(scene),
      [`${PROJECT}/sdf/b.glsl`]: 'float map(vec3 p) { return length(p) - 1.0; }',
      [`${PROJECT}/materials/wood.material.json`]: JSON.stringify(wood),
      ...Object.fromEntries(
        Object.entries(images).map(([f, x]) => [`${PROJECT}/textures/${f}`, x]),
      ),
    });
  };

  it('images are copied as they are, not scanned, and are no scene data', async () => {
    const s = project({ 'w.png': IMAGE, 'r.png': 'R', 'unused.png': 'U' });
    const r = await exportWebPlayer(s.deps, info(), OUT);
    expect(r.problems).toMatchObject({ missing: [], refused: [] });
    expect(r.ok).toBe(true);
    expect(s.tree(`${OUT}/textures`)).toEqual(['r.png', 'w.png']);
    expect(s.data.get(`${OUT}/textures/w.png`)).toBe(IMAGE);
    expect(s.log.filter((l) => l.startsWith('copy') && l.includes('/textures/'))).toHaveLength(2);
    expect(
      manifestOf(s)
        .files.filter((f) => f.kind === 'texture')
        .map((f) => f.path),
    ).toEqual(['textures/r.png', 'textures/w.png']);
    expect(r.size.textureBytes).toBe(IMAGE.length + 1);
    expect(r.size.dataBytes).toBeLessThan(1024 * 1024);
    expect(r.warnings.join()).not.toContain('1 MB target');
  });

  it('a missing image and one the output cannot read stop the export, each named once', async () => {
    const s = project({ 'w.png': 'no image' });
    const image = (file: string, message: string) =>
      ({ type: 'image', material: 'wood', file: `textures/${file}`, message }) as const;
    const problems = [
      image('w.png', 'is not an image that can be read'),
      image('r.png', 'file not found in the project'),
    ];
    const i = info();
    const r = await exportWebPlayer(s.deps, { ...i, shaders: { ...i.shaders, problems } }, OUT);
    expect(r.ok).toBe(false);
    expect(r.problems.shaders).toEqual([]);
    expect(r.problems.missing).toEqual([
      {
        element: 'material "wood"',
        path: 'textures/r.png',
        message: 'file not found in the project',
      },
      {
        element: 'material "wood"',
        path: 'textures/w.png',
        message: 'is not an image that can be read',
      },
    ]);
    expect(s.log).toEqual([]);
  });
});

describe('G5P7: post passes', () => {
  const SCAN = '{"version": 1, "id": "scan", "shader": "lines.glsl", "point": "final"}\n';
  const LINES = 'vec3 post(vec3 color, vec2 uv) { return color; }\n';
  const withPost = (files: Record<string, string>) =>
    setup({
      ...projectFiles(),
      ...Object.fromEntries(
        Object.entries(files).map(([f, text]) => [`${PROJECT}/post/${f}`, text]),
      ),
    });

  it('writes the pass and its GLSL as they are; other files of the folder stay', async () => {
    const s = withPost({
      'scan.post.json': SCAN,
      'lines.glsl': LINES,
      'other.glsl': LINES,
      'Not An Id.post.json': '{}',
      'sub/deep.post.json': '{}',
    });
    const r = await exportWebPlayer(s.deps, info(), OUT);
    expect(r.problems.missing).toEqual([]);
    expect(r.ok).toBe(true);
    expect(s.tree(`${OUT}/post`)).toEqual(['lines.glsl', 'scan.post.json']);
    expect(s.data.get(`${OUT}/post/scan.post.json`)).toBe(SCAN);
    expect(manifestOf(s).files.find((f) => f.path === 'post/scan.post.json')?.kind).toBe('post');
  });

  it('a pass that does not parse stops the export with its reason; so does a secret', async () => {
    const bad = withPost({ 'scan.post.json': '{"version": 1}' });
    const r = await exportWebPlayer(bad.deps, info(), OUT);
    expect(r.ok).toBe(false);
    expect(r.problems.missing).toHaveLength(1);
    expect(r.problems.missing[0]).toMatchObject({ path: 'post/scan.post.json' });
    expect(r.problems.missing[0]!.message).toMatch(/^post\/scan\.post\.json: id: /);
    expect(bad.log).toEqual([]);

    const key = ['sk', 'abcdefghijklmnopqrstuvwxyz0123'].join('-');
    const secret = withPost({ 'scan.post.json': SCAN, 'lines.glsl': `// ${key}\n${LINES}` });
    const r2 = await exportWebPlayer(secret.deps, info(), OUT);
    expect(r2.problems.refused.map((p) => p.path)).toEqual(['post/lines.glsl']);
  });

  it('a project without post/ exports the same files as before', async () => {
    const s = setup();
    await exportWebPlayer(s.deps, info(), OUT);
    expect(s.tree(OUT).filter((f) => f.startsWith('post/'))).toEqual([]);
  });
});

describe('helpers', () => {
  it('effectModuleRefs lists the module types and the custom module files of an effect file', () => {
    expect(
      effectModuleRefs(
        '{"emitter":[{"module":"SpawnRate"}],"update":[{"module":"Gravity"},{"module":"mine.glsl"},{"module":"SpawnRate"}]}',
      ),
    ).toEqual({ types: ['SpawnRate', 'Gravity'], files: ['mine.glsl'] });
    expect(effectModuleRefs('not json')).toBeUndefined();
  });
  it('importedModules finds the app modules the scripts import', () => {
    expect(
      importedModules(
        [
          "import { a } from 'render-riff/midi';\nimport x from './local';",
          "await import('render-riff')",
        ],
        ['render-riff', 'render-riff/midi', 'render-riff/iphone'],
      ),
    ).toEqual(['render-riff', 'render-riff/midi']);
  });
});

describe('exportWebPlayer: fallback media (F6-10)', () => {
  it('a user-placed fallback file in an otherwise empty folder is accepted, kept and named in export.json', async () => {
    const s = setup();
    s.data.set(`${OUT}/fallback.webm`, 'video-bytes');
    const r = await exportWebPlayer(s.deps, info(), OUT);
    expect(r.problems.folder).toBeNull();
    expect(r.ok).toBe(true);
    expect(s.data.get(`${OUT}/fallback.webm`)).toBe('video-bytes');
    const j = manifestOf(s);
    expect(j.fallback).toBe('fallback.webm');
    expect(j.files.map((f) => f.path)).not.toContain('fallback.webm');
  });
  it('it survives a second export', async () => {
    const s = setup();
    s.data.set(`${OUT}/fallback.png`, 'img');
    await exportWebPlayer(s.deps, info(), OUT);
    const r = await exportWebPlayer(s.deps, info(), OUT);
    expect(r.ok).toBe(true);
    expect(s.data.get(`${OUT}/fallback.png`)).toBe('img');
    expect(manifestOf(s).fallback).toBe('fallback.png');
  });
  it('no fallback file: no fallback key; other foreign files still refuse the folder', async () => {
    const s = setup();
    await exportWebPlayer(s.deps, info(), OUT);
    expect(manifestOf(s)).not.toHaveProperty('fallback');
    const t = setup();
    t.data.set(`${OUT}/fallback.mp4`, 'v');
    t.data.set(`${OUT}/other.txt`, 'x');
    expect((await exportWebPlayer(t.deps, info(), OUT)).problems.folder).toMatch(/not empty/);
  });
});

describe('F6-R2: final-review fixes', () => {
  const sha = (t: string) => createHash('sha256').update(t).digest('hex');

  it('conc-3: each file is read once; an edit after the read does not split export.json from the content', async () => {
    const s = setup();
    const glsl = `${PROJECT}/default/acceleration.glsl`;
    s.afterRead.set(glsl, () => s.data.set(glsl, 'vec3 acceleration() { edited }\n'));
    const r = await exportWebPlayer(s.deps, info(), OUT);
    expect(r.ok).toBe(true);
    const written = s.data.get(`${OUT}/default/acceleration.glsl`)!;
    const listed = manifestOf(s).files.find((f) => f.path === 'default/acceleration.glsl')!;
    expect(listed.hash).toBe(sha(written));
  });

  it('conc-3: a copied (audio) file that changed since its hash stops the write', async () => {
    const files = new Map([['/a', 'one']]);
    const fs = {
      copyFile: async (from: string, to: string) => void files.set(to, `${files.get(from)}!`),
      info: async (p: string) => ({ hash: sha(files.get(p)!), bytes: files.get(p)!.length }),
    };
    await expect(
      copyVerified(fs, '/a', '/b', { hash: sha('one'), bytes: 3 }, 'audio/a.wav'),
    ).rejects.toThrow('audio/a.wav changed during the export');
  });

  it('conc-3: a shader table that moved before the write stops it (nothing written)', async () => {
    const s = setup();
    s.deps.shadersNow = async () => ({ table: {}, problems: [] });
    const r = await exportWebPlayer(s.deps, info(), OUT);
    expect(r.ok).toBe(false);
    expect(r.problems.shaders.at(-1)!.message).toMatch(/project changed during the export/);
    expect(s.tree(OUT)).toEqual([]);
    s.deps.shadersNow = async () => info().shaders;
    expect((await exportWebPlayer(s.deps, info(), OUT)).ok).toBe(true);
  });

  it('conc-4: a re-export stopped mid-way leaves a folder the next export accepts', async () => {
    const s = setup();
    await exportWebPlayer(s.deps, info(), OUT);
    s.data.delete(`${PLAYER}/assets/index-1.js`);
    s.data.set(`${PLAYER}/assets/index-2.js`, 'console.log(2)');
    s.failRenameOn(`${OUT}/index.html`);
    await expect(exportWebPlayer(s.deps, info(), OUT)).rejects.toThrow(/EBUSY/);
    // the old index.html still has its files; every file in the folder is listed
    expect(s.tree(OUT)).toContain('assets/index-1.js');
    expect(s.tree(OUT)).toContain('assets/index-2.js');
    const listed = manifestOf(s).files.map((f) => f.path);
    for (const p of s.tree(OUT)) if (p !== 'export.json') expect(listed).toContain(p);
    s.failRenameOn(null);
    const r = await exportWebPlayer(s.deps, info(), OUT);
    expect(r.problems.folder).toBeNull();
    expect(r.ok).toBe(true);
    expect(s.tree(OUT)).not.toContain('assets/index-1.js');
    expect(manifestOf(s).files.map((f) => f.path)).not.toContain('assets/index-1.js');
  });

  it('conc-4: old files are deleted only after the new files are in', async () => {
    const s = setup();
    await exportWebPlayer(s.deps, info(), OUT);
    s.data.delete(`${PLAYER}/assets/index-1.js`);
    s.data.set(`${PLAYER}/assets/index-2.js`, 'console.log(2)');
    s.log.length = 0;
    await exportWebPlayer(s.deps, info(), OUT);
    const unlinkAt = s.log.indexOf(`unlink ${OUT}/assets/index-1.js`);
    const indexAt = s.log.findIndex((l) => l.endsWith(`-> ${OUT}/index.html`));
    expect(unlinkAt).toBeGreaterThan(indexAt);
    expect(s.log.findIndex((l) => l.endsWith(`-> ${OUT}/export.json`))).toBeLessThan(indexAt);
  });

  it('conc-5: a link in a previous export folder is a folder problem; nothing is written', async () => {
    const s = setup();
    await exportWebPlayer(s.deps, info(), OUT);
    s.links.add(`${OUT}/assets/index-1.js`);
    s.log.length = 0;
    const r = await exportWebPlayer(s.deps, info(), OUT);
    expect(r.problems.folder).toMatch(/assets\/index-1\.js, which is a link/);
    expect(s.log).toEqual([]);
  });

  it("conc-6: the temp folder of a re-export is inside the target; a stopped run's is cleaned up", async () => {
    const s = setup();
    await exportWebPlayer(s.deps, info(), OUT);
    s.data.set(`${OUT}/.rr-export.tmp/assets/old.js`, 'left by a killed run');
    s.log.length = 0;
    const r = await exportWebPlayer(s.deps, info(), OUT);
    expect(r.ok).toBe(true);
    expect(
      s.log
        .filter((l) => /^(write|copy) /.test(l))
        .every((l) => l.includes(`${OUT}/.rr-export.tmp/`)),
    ).toBe(true);
    expect([...s.data.keys()].some((p) => p.includes('.rr-export'))).toBe(false);
    // a new folder: a stale temp beside it is cleaned too
    s.data.set('/vol7/out/.other.rr-export.tmp/x.js', 'stale');
    expect((await exportWebPlayer(s.deps, info(), '/vol7/out/other')).ok).toBe(true);
    expect(s.data.has('/vol7/out/.other.rr-export.tmp/x.js')).toBe(false);
  });

  it('conc-9: a project file at a generated path is refused, not silently kept', async () => {
    const s = setup({ ...projectFiles(), [`${PROJECT}/shaders.json`]: 'void f() {}\n' });
    s.deps.functionFiles = async () => ({ 'free-particles.acceleration': 'shaders.json' });
    const r = await exportWebPlayer(s.deps, info(), null);
    expect(r.problems.refused).toContainEqual(
      expect.objectContaining({
        path: 'shaders.json',
        message: expect.stringMatching(/generated/),
      }),
    );
    expect(r.ok).toBe(false);
  });

  it('conc-1: the folder check resolves the folder; a refusal is the folder problem', async () => {
    const s = setup();
    s.deps.checkDir = async () => ({
      ok: false,
      reason: 'The export folder is inside the project',
    });
    const r = await exportWebPlayer(s.deps, info(), '/vol7/link-to-project');
    expect(r.problems.folder).toBe('The export folder is inside the project');
    expect(s.log).toEqual([]);
    s.deps.checkDir = async () => ({ ok: true, path: OUT });
    const w = await exportWebPlayer(s.deps, info(), '/vol7/alias');
    expect(w.ok).toBe(true);
    expect(s.tree(OUT)).toContain('export.json');
  });

  it('spec-7: the decode memory of each audio file is in the report', () => {
    const timelines = new Map([
      [
        'intro',
        {
          asset: {
            tickResolution: 1000,
            duration: 300_000,
            audio: { file: 'audio/song.wav' },
          } as unknown as TimelineAsset,
        },
      ],
    ]);
    expect(audioDecodeLines(['audio/song.wav', 'audio/unused.wav'], timelines)).toEqual([
      'audio/song.wav: decoded into memory by the browser, at least 109.9 MB for the 300 s timeline (length × 48 kHz × 2 ch × 4 byte)',
    ]);
  });

  it('spec-4: a dry run reports the folder problems for dir and writes nothing', async () => {
    const s = setup();
    s.deps.dryRun = true;
    const r = await exportWebPlayer(s.deps, info(), OUT);
    expect(r.ok).toBe(true);
    expect(r.written).toBeNull();
    expect(s.log).toEqual([]);
    s.data.set(`${OUT}/photo.jpg`, 'mine');
    expect((await exportWebPlayer(s.deps, info(), OUT)).problems.folder).toMatch(/not empty/);
  });
});

/** `m` as a file system that ignores case and keeps the spelling a name was made with (macOS, Windows). */
function ignoreCase(m: ReturnType<typeof memFs>): ExportFs {
  /** `path` as it is spelled on the disk, as far as it exists. */
  const real = (path: string): string => {
    let at = '';
    for (const name of path.split('/').slice(1)) {
      const want = `${at}/${name}`.toLowerCase();
      const hit = [...m.data.keys()].find((p) => `${p}/`.toLowerCase().startsWith(`${want}/`));
      at = hit ? hit.slice(0, want.length) : `${at}/${name}`;
    }
    return at;
  };
  const { fs } = m;
  return {
    listFiles: (dir, project) => fs.listFiles(real(dir), project),
    readText: (p) => fs.readText(real(p)),
    readBytes: (p) => fs.readBytes(real(p)),
    info: (p) => fs.info(real(p)),
    writeFile: (p, text) => fs.writeFile(real(p), text),
    writeBytes: (p, bytes) => fs.writeBytes(real(p), bytes),
    isLink: (p) => fs.isLink(real(p)),
    copyFile: (from, to) => fs.copyFile(real(from), real(to)),
    mkdir: (p) => fs.mkdir(real(p)),
    // onto another file: its name stays; onto itself: the new spelling
    rename: (from, to) =>
      fs.rename(
        real(from),
        real(from) === real(to) ? join(real(dirname(to)), to.slice(dirname(to).length)) : real(to),
      ),
    unlink: (p) => fs.unlink(real(p)),
    rmdir: (p) => fs.rmdir(real(p)),
  };
}

describe('M4F1: names that differ in case only', () => {
  /** An export with the player files `from`, then one with `to` in their place. */
  const twice = async (from: string[], to: string[], caseless: boolean) => {
    const s = setup();
    const deps = caseless ? { ...s.deps, fs: ignoreCase(s) } : s.deps;
    for (const p of from) s.data.set(`${PLAYER}/${p}`, 'old');
    expect((await exportWebPlayer(deps, info(), OUT)).written).not.toBeNull();
    for (const p of from) s.data.delete(`${PLAYER}/${p}`);
    for (const p of to) s.data.set(`${PLAYER}/${p}`, 'new');
    const again = () => exportWebPlayer(deps, info(), OUT);
    return { ...s, again };
  };
  const listed = (s: ReturnType<typeof memFs>) =>
    [...manifestOf(s).files.map((f) => f.path), EXPORT_MANIFEST_FILE].sort();

  for (const caseless of [true, false]) {
    const on = caseless ? 'a file system that ignores case' : 'a case-sensitive file system';
    it(`a renamed file is there under its new name only: ${on}`, async () => {
      const s = await twice(['img/wood.png'], ['img/Wood.png'], caseless);
      const r = await s.again();
      expect(r.ok).toBe(true);
      expect(s.tree(`${OUT}/img`)).toEqual(['Wood.png']);
      expect(s.data.get(`${OUT}/img/Wood.png`)).toBe('new');
      expect(s.tree(OUT)).toEqual(listed(s));
    });

    it(`so is one in a renamed folder; old files of that folder go: ${on}`, async () => {
      const s = await twice(
        ['Img/a/wood.png', 'Img/a/gone.png'],
        ['img/A/wood.png', 'img/A/more.png'],
        caseless,
      );
      s.data.set(`${OUT}/Img/mine.txt`, 'of the user');
      expect((await s.again()).ok).toBe(true);
      expect(s.tree(`${OUT}/img/A`)).toEqual(['more.png', 'wood.png']);
      expect(s.data.get(`${OUT}/img/A/wood.png`)).toBe('new');
      const mine = `${caseless ? 'img' : 'Img'}/mine.txt`;
      expect(s.data.get(`${OUT}/${mine}`)).toBe('of the user');
      expect(s.tree(OUT)).toEqual([...listed(s), mine].sort());
    });
  }

  it('stopped before the end: every file is still there, and the next export puts it right', async () => {
    const s = await twice(['img/wood.png'], ['img/Wood.png'], true);
    s.failRenameOn('/index.html');
    await expect(s.again()).rejects.toThrow(/EBUSY/);
    expect(s.tree(`${OUT}/img`)).toHaveLength(1);
    s.failRenameOn(null);
    expect((await s.again()).ok).toBe(true);
    expect(s.tree(OUT)).toEqual(listed(s));
  });

  it('the name on the disk cannot be changed: the file stays, and the report says so', async () => {
    const s = await twice(['img/wood.png'], ['img/Wood.png'], true);
    s.failRenameOn('/img/Wood.png');
    const r = await s.again();
    expect(r.written).not.toBeNull();
    expect(s.data.get(`${OUT}/img/wood.png`)).toBe('new');
    expect(r.warnings.join('\n')).toMatch(/img\/Wood\.png is named img\/wood\.png/);
  });

  it("a file of the user's that a new one would replace refuses the folder, only where case is ignored", async () => {
    for (const caseless of [true, false]) {
      const s = await twice(['a.txt'], ['b.txt'], caseless);
      s.data.set(`${OUT}/B.txt`, 'of the user');
      const r = await s.again();
      expect(r.problems.folder).toBe(
        caseless ? 'the folder has B.txt, which the previous export did not write' : null,
      );
      expect(s.data.get(`${OUT}/B.txt`)).toBe('of the user');
    }
  });

  it('on the disk of this machine', async () => {
    const root = mkdtempSync(join(tmpdir(), 'rr-m4f1-'));
    try {
      for (const [path, text] of Object.entries(projectFiles())) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), text);
      }
      const deps: ExportDeps = {
        ...setup().deps,
        ...{ fs: nodeExportFs, projectDir: join(root, PROJECT) },
        ...{ userDataDir: join(root, USER_DATA), playerDir: join(root, PLAYER) },
      };
      const out = join(root, 'out');
      mkdirSync(join(root, PLAYER, 'Img'));
      writeFileSync(join(root, PLAYER, 'Img/wood.png'), 'old');
      await exportWebPlayer(deps, info(), out);
      expect(readdirSync(join(out, 'Img'))).toEqual(['wood.png']);
      rmSync(join(root, PLAYER, 'Img'), { recursive: true });
      mkdirSync(join(root, PLAYER, 'img'));
      writeFileSync(join(root, PLAYER, 'img/Wood.png'), 'new');
      expect((await exportWebPlayer(deps, info(), out)).ok).toBe(true);
      expect(readdirSync(out)).toContain('img');
      expect(readdirSync(join(out, 'img'))).toEqual(['Wood.png']);
      expect(existsSync(join(out, '.rr-export.tmp'))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
