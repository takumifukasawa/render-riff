import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { openScriptFile, resolveScriptFile } from './script-open';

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

describe('openScriptFile (SB06)', () => {
  it('calls the host with the absolute path only for an allowed file', async () => {
    const opened: string[] = [];
    expect(await openScriptFile(root, 'scripts/a.ts', (p) => void opened.push(p))).toBe(true);
    expect(await openScriptFile(root, '../secret.ts', (p) => void opened.push(p))).toBe(false);
    expect(opened).toEqual([join(root, 'scripts', 'a.ts')]);
  });
});
