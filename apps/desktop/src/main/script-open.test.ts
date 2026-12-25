import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { isOpenableScript } from '../shared/scripts';
import { openScriptFile, resolveDocFile, resolveScriptFile } from './script-open';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'rr-open-'));
  mkdirSync(join(root, 'scripts', 'sub'), { recursive: true });
  writeFileSync(join(root, 'scripts', 'a.ts'), 'export {};\n');
  writeFileSync(join(root, 'scripts', 'sub', 'b.ts'), 'export {};\n');
  writeFileSync(join(root, 'secret.ts'), 'x\n');
});

describe('resolveScriptFile (SB06)', () => {
  it('accepts a script of the project, nested too', async () => {
    expect(await resolveScriptFile(root, 'scripts/a.ts')).toBe(join(root, 'scripts', 'a.ts'));
    expect(await resolveScriptFile(root, 'scripts/sub/b.ts')).toBe(
      join(root, 'scripts', 'sub', 'b.ts'),
    );
  });
  it('refuses everything that leaves scripts/ or is not a script', async () => {
    for (const f of [
      '../secret.ts',
      'scripts/../secret.ts',
      'secret.ts',
      '/etc/passwd',
      'scripts/missing.ts',
      'scripts/sub',
      'scripts/a.js',
      'scripts/a.ts\0.txt',
      '',
    ])
      expect(await resolveScriptFile(root, f), f).toBeNull();
  });
  it('refuses a symlink that points out of scripts/', async () => {
    symlinkSync(join(root, 'secret.ts'), join(root, 'scripts', 'link.ts'));
    expect(await resolveScriptFile(root, 'scripts/link.ts')).toBeNull();
  });
});

describe('resolveDocFile (M4R)', () => {
  it('accepts a material or post pass file directly in its folder, nothing else', async () => {
    for (const d of ['materials/sub', 'post']) mkdirSync(join(root, d), { recursive: true });
    const good = ['materials/a.material.json', 'post/b.post.json'];
    const bad = ['materials/a.glsl', 'materials/sub/a.material.json', 'post/a.material.json'];
    for (const f of [...good, ...bad]) writeFileSync(join(root, f), '{');
    symlinkSync(join(root, 'secret.ts'), join(root, 'materials/link.material.json'));
    for (const f of good) expect(await resolveDocFile(root, f)).toBe(join(root, f));
    for (const f of [
      ...bad,
      'materials/link.material.json',
      'materials/none.material.json',
      'materials/../post/b.post.json',
      'secret.ts',
    ])
      expect(await resolveDocFile(root, f), f).toBeNull();
    const opened: string[] = [];
    expect(await openScriptFile(root, good[1]!, (p) => void opened.push(p))).toEqual({ ok: true });
    expect(opened).toEqual([join(root, good[1]!)]);
  });
});

describe('openScriptFile (SB06)', () => {
  it('calls the host with the absolute path only for an allowed file', async () => {
    const opened: string[] = [];
    expect(await openScriptFile(root, 'scripts/a.ts', (p) => void opened.push(p))).toEqual({
      ok: true,
    });
    expect(await openScriptFile(root, '../secret.ts', (p) => void opened.push(p))).toEqual({
      ok: false,
      reason: expect.stringMatching(/not a \.ts file under scripts\//),
    });
    expect(opened).toEqual([join(root, 'scripts', 'a.ts')]);
  });

  // RB01 (review B completeness C2): a failure says why (the editor's Console shows it)
  it('says why when the file is gone or the OS cannot open it', async () => {
    expect(await openScriptFile(root, 'scripts/missing.ts', () => {})).toEqual({
      ok: false,
      reason: expect.stringMatching(/gone/),
    });
    expect(
      await openScriptFile(root, 'scripts/a.ts', () => {
        throw new Error('no application knows how to open .ts');
      }),
    ).toEqual({ ok: false, reason: expect.stringMatching(/no application knows/) });
    expect(
      await openScriptFile(root, 'scripts/a.ts', async () => {
        throw new Error('later');
      }),
    ).toEqual({ ok: false, reason: expect.stringMatching(/later/) });
  });
});

describe('isOpenableScript (RB01)', () => {
  it('is a .ts file under scripts/, not the folder or another kind of file', () => {
    expect(isOpenableScript('scripts/a.ts')).toBe(true);
    expect(isOpenableScript('scripts/sub/b.ts')).toBe(true);
    for (const f of ['scripts', 'scripts/', 'scripts/a.js', 'scripts/a.d.ts', 'a.ts', ''])
      expect(isOpenableScript(f), f).toBe(false);
  });
});
