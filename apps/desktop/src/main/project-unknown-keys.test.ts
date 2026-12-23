// MD1: every write of project.json keeps the keys this build does not know (a later build's):
// of the envelope, of `project` and of `settings`.
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_LOOK } from '../shared/project-look';
import { createModuleGate } from './module-gate';
import { renameProjectFunctionFiles } from './project-function-files';
import { writeProjectLook } from './project-look';
import { setProjectModule } from './project-modules';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'rr-unknown-keys-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const file = () => join(root, 'project.json');
const LATER = {
  kind: 'render-riff.project',
  version: 1,
  note: 'mine',
  later: { a: [1, null] },
  project: { name: 'p', author: 'me', settings: { future: { b: true }, list: [1] } },
};
const withSetting = (key: string, value: unknown) => ({
  ...LATER,
  project: { ...LATER.project, settings: { ...LATER.project.settings, [key]: value } },
});

const WRITES: [string, () => Promise<{ problem: string | null }>, string, unknown][] = [
  ['Look', () => writeProjectLook(root, DEFAULT_LOOK), 'look', DEFAULT_LOOK],
  [
    'Modules',
    () => setProjectModule(root, createModuleGate(), 'render-riff/midi', false),
    'modules',
    { 'render-riff/midi': { enabled: false } },
  ],
  [
    'Rename',
    () =>
      renameProjectFunctionFiles(
        root,
        { grade: 'default/grade.glsl' },
        { from: 'default/grade.glsl', to: 'default/look.glsl' },
      ),
    'functionFiles',
    { grade: 'default/look.glsl' },
  ],
];

describe('writes of project.json keep unknown keys (MD1)', () => {
  for (const [name, write, key, value] of WRITES)
    it(name, async () => {
      writeFileSync(file(), JSON.stringify(LATER));
      expect((await write()).problem).toBeNull();
      expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual(withSetting(key, value));
      expect(readdirSync(root)).toEqual(['project.json']);
    });

  it('all three at once: each write starts from what the one before it left', async () => {
    writeFileSync(file(), JSON.stringify(LATER));
    await Promise.all(WRITES.map(([, write]) => write()));
    const { settings } = (JSON.parse(readFileSync(file(), 'utf8')) as typeof LATER).project;
    expect(settings).toEqual({
      ...LATER.project.settings,
      ...Object.fromEntries(WRITES.map(([, , key, value]) => [key, value])),
    });
  });
});
