// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../..');

describe('preload wiring', () => {
  it('main loads the .cjs preload under sandbox', () => {
    const main = readFileSync(resolve(root, 'src/main/index.ts'), 'utf8');
    expect(main).toMatch(/preload\/index\.cjs/);
    expect(main).toMatch(/sandbox:\s*true/);
    expect(main).toMatch(/contextIsolation:\s*true/);
  });

  it('built preload is a CommonJS file with no ESM syntax', () => {
    execFileSync('npx', ['electron-vite', 'build'], { cwd: root, stdio: 'pipe' });
    const out = readFileSync(resolve(root, 'out/preload/index.cjs'), 'utf8');
    expect(out).toMatch(/require\(["']electron["']\)/);
    expect(out).not.toMatch(/^\s*(export|import)\s/m);
    expect(out).toMatch(/exposeInMainWorld\(["']api["']/);
  }, 60_000);
});
