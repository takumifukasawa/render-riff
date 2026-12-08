// typecheck-if-ts.sh (CS04): runs the real typecheck only when a type-relevant file is in the list.
// The real command is replaced via TYPECHECK_IF_TS_CMD so these tests never run tsc.
import process from 'node:process';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const sh = join(dirname(fileURLToPath(import.meta.url)), 'typecheck-if-ts.sh');
const run = (files, cmd = 'echo RAN; exit 0') =>
  spawnSync('bash', [sh, ...files], {
    env: { ...process.env, TYPECHECK_IF_TS_CMD: cmd },
    encoding: 'utf8',
  });

describe('typecheck-if-ts.sh', () => {
  it.each([
    'a/b.ts',
    'a/b.tsx',
    'a/b.mts',
    'a/b.cts',
    'a/b.d.ts',
    'tsconfig.base.json',
    'apps/desktop/tsconfig.web.json',
    'package.json',
    'apps/ios/package.json',
    'package-lock.json',
    'vite.config.ts',
    'apps/x/vitest.config.mjs',
    'apps/ios/vite.config.js',
    'sketches/a.json',
    'schemas/scene.schema.json',
    'crates/x/src/lib.rs',
    'Cargo.toml',
    'crates/x/Cargo.toml',
    'Cargo.lock',
  ])('runs the typecheck for %s', (f) => {
    const r = run([f]);
    expect(r.stdout).toContain('RAN');
    expect(r.status).toBe(0);
  });

  it('skips with a message when no type-relevant file is given', () => {
    const r = run(['docs/a.md', 'scripts/x.mjs', 'README.md']);
    expect(r.stdout).not.toContain('RAN');
    expect(r.stdout).toContain('型に関わるファイルなし');
    expect(r.status).toBe(0);
  });

  it('skips when called with no files', () => {
    const r = run([]);
    expect(r.stdout).not.toContain('RAN');
    expect(r.status).toBe(0);
  });

  it('runs when any one of several files is type-relevant, and passes the failure through', () => {
    const r = run(['docs/a.md', 'src/x.ts'], 'echo RAN; exit 3');
    expect(r.stdout).toContain('RAN');
    expect(r.status).toBe(3);
    expect(r.stdout).toContain('型エラー。出力の file(line,col) を直す');
  });
});
