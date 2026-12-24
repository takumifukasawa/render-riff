import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkSampleProjectDir,
  createProjectFromSample,
  removeCreatedProject,
} from './project-new';

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'rr-pj02-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function sample(): string {
  const s = tmp();
  writeFileSync(join(s, 'project.json'), '{"old":true}');
  mkdirSync(join(s, 'default'));
  writeFileSync(join(s, 'default', 'acceleration.glsl'), 'vec3 a;');
  mkdirSync(join(s, 'scenes')); // local work of a dev run: not part of the sample
  writeFileSync(join(s, 'scenes', 'main.scene.json'), '{}');
  return s;
}

describe('createProjectFromSample (PJ02)', () => {
  it('copies the sample entries, not local scenes, and names project.json after the folder', async () => {
    const target = join(tmp(), 'My Show');
    const r = await createProjectFromSample(sample(), target);
    expect(r.name).toBe('My Show');
    expect(readFileSync(join(target, 'default', 'acceleration.glsl'), 'utf8')).toBe('vec3 a;');
    expect(existsSync(join(target, 'scenes'))).toBe(false);
    expect(JSON.parse(readFileSync(join(target, 'project.json'), 'utf8'))).toEqual({
      kind: 'render-riff.project',
      version: 1,
      // F4R: there is no old `scene.surface` in it: a surface.glsl made later is not converted
      project: { name: 'My Show', settings: { surfaceMigrated: true } },
    });
  });

  it('accepts an existing empty folder, refuses a non-empty one and a file', async () => {
    const s = sample();
    const empty = tmp();
    await createProjectFromSample(s, empty);
    expect(existsSync(join(empty, 'project.json'))).toBe(true);
    await expect(createProjectFromSample(s, empty)).rejects.toThrow(/not empty/);
    const file = join(tmp(), 'f');
    writeFileSync(file, 'x');
    await expect(createProjectFromSample(s, file)).rejects.toThrow(/not a folder/);
  });

  // RV01 (review try-out L4): a failed copy must not leave a non-empty folder behind (a retry
  // would then fail with "folder is not empty"); only what this call created is removed
  const brokenSample = () => {
    const s = sample();
    mkdirSync(join(s, 'field'));
    writeFileSync(join(s, 'field', 'fieldUpdate.glsl'), 'vec3 f;');
    chmodSync(join(s, 'field', 'fieldUpdate.glsl'), 0o000); // unreadable: the copy fails there
    return s;
  };
  const canFail = process.platform !== 'win32' && process.getuid?.() !== 0;

  it.runIf(canFail)('a failed copy into a new folder removes the folder', async () => {
    const s = brokenSample();
    const target = join(tmp(), 'New Show');
    await expect(createProjectFromSample(s, target)).rejects.toThrow();
    expect(existsSync(target)).toBe(false);
    chmodSync(join(s, 'field', 'fieldUpdate.glsl'), 0o644);
    await createProjectFromSample(s, target); // the retry works
    expect(existsSync(join(target, 'project.json'))).toBe(true);
  });

  it.runIf(canFail)(
    'a failed copy into an existing empty folder empties it again, keeps it',
    async () => {
      const s = brokenSample();
      const target = tmp();
      await expect(createProjectFromSample(s, target)).rejects.toThrow();
      expect(readdirSync(target)).toEqual([]);
      chmodSync(join(s, 'field', 'fieldUpdate.glsl'), 0o644);
    },
  );

  it('removeCreatedProject undoes a finished create (a later step failed), nothing else', async () => {
    const s = sample();
    const parent = tmp();
    const target = join(parent, 'Show');
    writeFileSync(join(parent, 'keep.txt'), 'x');
    const r = await createProjectFromSample(s, target);
    await removeCreatedProject(r);
    expect(existsSync(target)).toBe(false);
    expect(existsSync(join(parent, 'keep.txt'))).toBe(true);
    const empty = tmp();
    const r2 = await createProjectFromSample(s, empty);
    writeFileSync(join(empty, 'user.txt'), 'later'); // not created by the call: kept
    await removeCreatedProject(r2);
    expect(readdirSync(empty)).toEqual(['user.txt']);
  });

  it('checkSampleProjectDir (RV01): the repo sample is usable; a folder without project.json is not', async () => {
    expect(
      await checkSampleProjectDir(join(import.meta.dirname, '../../../../sketches')),
    ).toBeNull();
    expect(await checkSampleProjectDir(tmp())).toMatch(/no project\.json/);
    const s = tmp();
    writeFileSync(join(s, 'project.json'), '{}');
    expect(await checkSampleProjectDir(s)).toMatch(/project\.json: /);
  });
});
