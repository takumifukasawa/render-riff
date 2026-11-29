import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createProjectFromSample } from './project-new';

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
      project: { name: 'My Show', settings: {} },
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
});
