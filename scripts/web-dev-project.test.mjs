import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { openProjectCopy } from './web-dev-project.mjs';

const dir = mkdtempSync(join(tmpdir(), 'rr-web-copy-'));
let open = null;
afterEach(() => {
  open?.close();
  rmSync(dir, { recursive: true, force: true });
});

it('follows the original and never writes to it', async () => {
  const source = join(dir, 'show');
  mkdirSync(join(source, 'default'), { recursive: true });
  writeFileSync(join(source, 'default/a.glsl'), 'one');
  writeFileSync(join(source, 'default/old.glsl'), 'x');
  open = openProjectCopy(source, join(dir, 'run'));
  const inCopy = (p) => join(open.copy, p);
  expect(readFileSync(inCopy('default/a.glsl'), 'utf8')).toBe('one');

  // edits in the browser version stay in the copy
  writeFileSync(inCopy('default/mine.glsl'), 'mine');
  writeFileSync(join(source, 'default/a.glsl'), 'two');
  mkdirSync(join(source, 'scenes'));
  writeFileSync(join(source, 'scenes/new.scene.json'), '{}');
  rmSync(join(source, 'default/old.glsl'));
  await vi.waitFor(
    () => {
      expect(readFileSync(inCopy('default/a.glsl'), 'utf8')).toBe('two');
      expect(existsSync(inCopy('scenes/new.scene.json'))).toBe(true);
      expect(existsSync(inCopy('default/old.glsl'))).toBe(false);
    },
    { timeout: 10_000 },
  );
  expect(readFileSync(inCopy('default/mine.glsl'), 'utf8')).toBe('mine');
  expect(existsSync(join(source, 'default/mine.glsl'))).toBe(false);

  expect(open.original(inCopy('default/a.glsl'))).toBe(join(open.source, 'default/a.glsl'));
  expect(open.original(inCopy('default/mine.glsl'))).toBe(inCopy('default/mine.glsl'));
});
