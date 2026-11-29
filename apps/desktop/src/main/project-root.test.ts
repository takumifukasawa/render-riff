import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { newProject, serializeProjectFile } from '../shared/project';
import { PACKAGED_SAMPLE_DIR, SAMPLE_PROJECT_ENTRIES } from '../shared/project-switch';
import {
  assertRealInside,
  createSwitchGate,
  ensureProjectFile,
  insideProject,
  projectPath,
  relaunchViaQuit,
  resolveProjectRoot,
  runGatedSwitch,
  sampleProjectDir,
  shouldShowPicker,
  switchProject,
} from './project-root';
import { projectsPath, readProjectsSync } from './projects-file';

const base = { userData: '/u', appPath: '/repo/apps/desktop', last: null, isDir: () => true };
const sample = join('/repo/apps/desktop', '..', '..', 'sketches');
const abs = resolve('/tmp/rr-sketches');

const dirs: string[] = [];
const tmp = (prefix = 'rr-project-') => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('resolveProjectRoot (PJ01)', () => {
  it('dev default is the sample project <repo>/sketches', () => {
    expect(resolveProjectRoot({ ...base, packaged: false, env: {} })).toEqual({
      root: sample,
      source: 'sample',
    });
  });
  it('an unpackaged build honours RENDER_RIFF_SKETCH_ROOT (absolute only), before the last project', () => {
    const last = resolve('/p/last');
    expect(
      resolveProjectRoot({ ...base, last, packaged: false, env: { RENDER_RIFF_SKETCH_ROOT: abs } }),
    ).toEqual({ root: abs, source: 'override' });
    for (const bad of ['', 'relative/dir']) {
      expect(
        resolveProjectRoot({ ...base, packaged: false, env: { RENDER_RIFF_SKETCH_ROOT: bad } })
          .root,
      ).toBe(sample);
    }
  });
  it('a packaged app ignores the variable and falls back to userData/sketches', () => {
    expect(
      resolveProjectRoot({ ...base, packaged: true, env: { RENDER_RIFF_SKETCH_ROOT: abs } }),
    ).toEqual({ root: join('/u', 'sketches'), source: 'app-data' });
  });
  it('the last opened project wins over the fallback when it is still a folder', () => {
    const last = resolve('/p/last');
    for (const packaged of [false, true]) {
      expect(resolveProjectRoot({ ...base, last, packaged, env: {} })).toEqual({
        root: last,
        source: 'last',
      });
      // gone (moved / deleted / unplugged drive): the fallback
      expect(
        resolveProjectRoot({ ...base, last, packaged, env: {}, isDir: () => false }).source,
      ).toBe(packaged ? 'app-data' : 'sample');
    }
    expect(resolveProjectRoot({ ...base, last: 'relative', packaged: false, env: {} }).source).toBe(
      'sample',
    );
  });
});

describe('projectPath / insideProject: nothing resolves outside the root', () => {
  const root = resolve('/p/root');
  it('accepts paths inside', () => {
    expect(projectPath(root, 'scenes', 'main.scene.json')).toBe(
      join(root, 'scenes', 'main.scene.json'),
    );
    expect(insideProject(root, join(root, 'a', 'b'))).toBe(true);
  });
  it('refuses the root itself, parents, siblings with a shared prefix and absolute segments', () => {
    for (const segs of [
      ['..'],
      ['..', 'x'],
      ['a', '..', '..', 'x'],
      ['/etc/passwd'],
      [resolve('/p/root-evil/x')],
      ['.'],
      [''],
    ]) {
      expect(() => projectPath(root, ...segs), segs.join('|')).toThrow(/outside the project/);
    }
    expect(insideProject(root, root)).toBe(false);
    expect(insideProject(root, `${root}-evil${sep}x`)).toBe(false);
    expect(insideProject(root, resolve('/p'))).toBe(false);
  });
});

describe('ensureProjectFile', () => {
  it('a folder without project.json gets one named after the folder', async () => {
    const parent = tmp();
    const root = join(parent, 'My Show');
    mkdirSync(root);
    const r = await ensureProjectFile(root, () => {});
    expect(r).toEqual({ project: newProject('My Show'), created: true });
    expect(readFileSync(join(root, 'project.json'), 'utf8')).toBe(
      serializeProjectFile(newProject('My Show')),
    );
    // second open reads it back
    expect(await ensureProjectFile(root, () => {})).toEqual({
      project: newProject('My Show'),
      created: false,
    });
  });
  it('creates a missing root folder (packaged userData/sketches on first start)', async () => {
    const root = join(tmp(), 'sketches');
    expect((await ensureProjectFile(root, () => {})).created).toBe(true);
    expect(existsSync(join(root, 'project.json'))).toBe(true);
  });
  it('a bad project.json is never overwritten: logged, the folder name is used', async () => {
    const root = tmp('rr-bad-');
    writeFileSync(join(root, 'project.json'), '{ broken');
    const logs: string[] = [];
    const r = await ensureProjectFile(root, (m) => logs.push(m));
    expect(r.created).toBe(false);
    expect(r.problem).toMatch(/not JSON/);
    expect(r.project.name).toMatch(/^rr-bad-/);
    expect(readFileSync(join(root, 'project.json'), 'utf8')).toBe('{ broken');
    expect(logs.join('\n')).toMatch(/project\.json/);
  });
});

describe('switchProject (setProjectRoot, 0016: switching relaunches)', () => {
  it('writes project.json, records the project as last / recent, drops the override and relaunches', async () => {
    const userData = tmp('rr-ud-');
    const folder = join(tmp(), 'Next');
    mkdirSync(folder);
    const env: Record<string, string | undefined> = { RENDER_RIFF_SKETCH_ROOT: '/x' };
    let relaunched = 0;
    await switchProject(folder, { userData, env, relaunch: () => relaunched++, log: () => {} });
    expect(relaunched).toBe(1);
    expect(env['RENDER_RIFF_SKETCH_ROOT']).toBeUndefined();
    expect(existsSync(join(folder, 'project.json'))).toBe(true);
    expect(readProjectsSync(projectsPath(userData))).toEqual({ last: folder, recent: [folder] });
    // and the next start resolves to it
    expect(
      resolveProjectRoot({
        packaged: true,
        userData,
        appPath: '/a',
        env,
        last: readProjectsSync(projectsPath(userData)).last,
        isDir: (p) => existsSync(p),
      }),
    ).toEqual({ root: folder, source: 'last' });
  });
  it('refuses a relative path or a missing folder, without relaunching or recording', async () => {
    const userData = tmp('rr-ud-');
    let relaunched = 0;
    const deps = { userData, env: {}, relaunch: () => relaunched++, log: () => {} };
    await expect(switchProject('rel/dir', deps)).rejects.toThrow(/absolute/);
    await expect(switchProject(join(userData, 'missing'), deps)).rejects.toThrow(/not a folder/);
    writeFileSync(join(userData, 'file'), 'x');
    await expect(switchProject(join(userData, 'file'), deps)).rejects.toThrow(/not a folder/);
    expect(relaunched).toBe(0);
    expect(existsSync(projectsPath(userData))).toBe(false);
  });
});

describe("the repo's sketches/ is the sample project", () => {
  it('has a tracked, valid project.json named "Sample"', async () => {
    const root = join(import.meta.dirname, '..', '..', '..', '..', 'sketches');
    const text = readFileSync(join(root, 'project.json'), 'utf8');
    expect(text).toBe(serializeProjectFile(newProject('Sample')));
    const r = await ensureProjectFile(root, () => {});
    expect(r).toEqual({ project: newProject('Sample'), created: false });
  });
});

describe('shouldShowPicker (PJ02)', () => {
  it('packaged: only without a recorded project; dev: only when forced', () => {
    const env = {};
    expect(shouldShowPicker({ packaged: true, source: 'app-data', env })).toBe(true);
    expect(shouldShowPicker({ packaged: true, source: 'last', env })).toBe(false);
    expect(
      shouldShowPicker({
        packaged: true,
        source: 'last',
        env: { RENDER_RIFF_FIRST_START_PICKER: '1' },
      }),
    ).toBe(false);
    expect(shouldShowPicker({ packaged: false, source: 'sample', env })).toBe(false);
    expect(
      shouldShowPicker({
        packaged: false,
        source: 'sample',
        env: { RENDER_RIFF_FIRST_START_PICKER: '1' },
      }),
    ).toBe(true);
  });
});

describe('sampleProjectDir', () => {
  const base = { appPath: resolve('/r/apps/desktop'), resourcesPath: resolve('/res') };
  it('dev: the repo sketches/ (or the override); packaged: the shipped resources, no override', () => {
    expect(sampleProjectDir({ ...base, packaged: false, env: {} })).toBe(resolve('/r/sketches'));
    expect(
      sampleProjectDir({ ...base, packaged: false, env: { RENDER_RIFF_SAMPLE_PROJECT: '/s' } }),
    ).toBe('/s');
    expect(
      sampleProjectDir({ ...base, packaged: true, env: { RENDER_RIFF_SAMPLE_PROJECT: '/s' } }),
    ).toBe(join(resolve('/res'), PACKAGED_SAMPLE_DIR));
  });
  it('the repo sample has every entry the new project copies', () => {
    const repo = resolve(import.meta.dirname, '../../../../sketches');
    for (const e of SAMPLE_PROJECT_ENTRIES) expect(existsSync(join(repo, e))).toBe(true);
  });
});

describe('relaunchViaQuit / runGatedSwitch (RV01)', () => {
  it('relaunches, then quits through the normal path (never app.exit: before-quit must run)', () => {
    const calls: string[] = [];
    relaunchViaQuit({ relaunch: () => calls.push('relaunch'), quit: () => calls.push('quit') });
    expect(calls).toEqual(['relaunch', 'quit']);
  });

  it('refuses a second switch while one runs, and every switch once relaunching', async () => {
    const gate = createSwitchGate();
    let release!: () => void;
    const first = runGatedSwitch(gate, () => new Promise<void>((r) => (release = r)));
    await expect(runGatedSwitch(gate, async () => 1)).rejects.toThrow(/already in progress/);
    release();
    await first;
    expect(await runGatedSwitch(gate, async () => 2)).toBe(2); // free again
    await expect(runGatedSwitch(gate, async () => Promise.reject(new Error('x')))).rejects.toThrow(
      'x',
    );
    expect(gate.busy).toBe(false); // a failure frees it too
    gate.relaunching = true;
    await expect(runGatedSwitch(gate, async () => 3)).rejects.toThrow(/already in progress/);
  });
});

describe('assertRealInside (RV01: links may not lead out of the project)', () => {
  const canLink = process.platform !== 'win32';
  it.runIf(canLink)('refuses a symlinked folder or file that points outside', async () => {
    const root = tmp();
    const outside = tmp();
    writeFileSync(join(outside, 'secret.json'), 'x');
    symlinkSync(outside, join(root, 'scenes'));
    await expect(assertRealInside(root, join(root, 'scenes', 'main.scene.json'))).rejects.toThrow(
      /outside the project folder/,
    );
    mkdirSync(join(root, 'default'));
    symlinkSync(join(outside, 'secret.json'), join(root, 'default', 'acceleration.glsl'));
    await expect(
      assertRealInside(root, join(root, 'default', 'acceleration.glsl')),
    ).rejects.toThrow(/outside/);
  });

  it.runIf(canLink)(
    'accepts real folders, not-yet-existing paths and a linked project root',
    async () => {
      const root = tmp();
      mkdirSync(join(root, 'default'));
      writeFileSync(join(root, 'default', 'acceleration.glsl'), 'x');
      await assertRealInside(root, join(root, 'default', 'acceleration.glsl'));
      await assertRealInside(root, join(root, 'scenes', 'new.scene.json')); // nothing there yet
      const link = join(tmp(), 'link-to-root');
      symlinkSync(root, link);
      await assertRealInside(link, join(link, 'default', 'acceleration.glsl'));
      const inner = join(root, 'alias');
      symlinkSync(join(root, 'default'), inner); // a link that stays inside is fine
      await assertRealInside(root, join(inner, 'acceleration.glsl'));
    },
  );
});
