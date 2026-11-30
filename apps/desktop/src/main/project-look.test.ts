import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseProjectFile, serializeProjectFile } from '../shared/project';
import { DEFAULT_LOOK } from '../shared/project-look';
import { readProjectLook, writeProjectLook } from './project-look';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'rr-look-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const writeProject = (settings: Record<string, unknown>) =>
  writeFileSync(join(root, 'project.json'), serializeProjectFile({ name: 'p', settings }));
const settingsOf = () => {
  const r = parseProjectFile(readFileSync(join(root, 'project.json'), 'utf8'));
  if (!r.ok) throw new Error(r.problem);
  return r.project.settings;
};

describe('project look in project.json (UI06)', () => {
  it('an older project without the key (or without a file) reads Dense', async () => {
    expect(await readProjectLook(root)).toEqual(DEFAULT_LOOK);
    writeProject({ functionFiles: {} });
    expect(await readProjectLook(root)).toEqual(DEFAULT_LOOK);
  });

  it('writes the sanitised look, keeps the name and the other settings, leaves no temp file', async () => {
    writeProject({ other: 7 });
    const r = await writeProjectLook(root, { ...DEFAULT_LOOK, fontSize: 40, fg: '#ABCDEF', x: 1 });
    expect(r.problem).toBeNull();
    expect(r.look.fg).toBe('#abcdef');
    const s = settingsOf();
    expect(s['other']).toBe(7);
    expect(s['look']).toEqual({ ...DEFAULT_LOOK, fontSize: 40, fg: '#abcdef' });
    expect(readdirSync(root)).toEqual(['project.json']);
    expect((await readProjectLook(root)).fontSize).toBe(40);
  });

  it('refuses to write an unusable project.json and says why', async () => {
    writeFileSync(join(root, 'project.json'), '{not json');
    const r = await writeProjectLook(root, DEFAULT_LOOK);
    expect(r.problem).toMatch(/project\.json is unusable/);
    expect(readFileSync(join(root, 'project.json'), 'utf8')).toBe('{not json');
  });

  it('concurrent writes are serialised: the last one wins and the file stays valid', async () => {
    writeProject({});
    await Promise.all(
      [10, 20, 30, 40].map((fontSize) => writeProjectLook(root, { ...DEFAULT_LOOK, fontSize })),
    );
    expect((await readProjectLook(root)).fontSize).toBe(40);
  });
});
