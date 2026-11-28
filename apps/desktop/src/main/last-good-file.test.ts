import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_LAST_GOOD_FILE_BYTES } from '../shared/last-good';
import { lastGoodPath, readLastGood, writeLastGood } from './last-good-file';

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'rr-lastgood-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('last-good file', () => {
  it('writes atomically (no temp file left) and reads back', async () => {
    const dir = tmp();
    const p = lastGoodPath(join(dir, 'nested'));
    expect(await readLastGood(p)).toBeNull();
    const doc = { version: 1 as const, sources: { a: 'x' }, params: { 'bloom.enabled': false } };
    await writeLastGood(p, doc);
    await writeLastGood(p, { ...doc, sources: { a: 'y' } });
    expect(await readLastGood(p)).toEqual({ ...doc, sources: { a: 'y' } });
    expect(readdirSync(join(dir, 'nested'))).toEqual(['last-good.json']);
  });

  it('a file over the size cap is not read (R411, review 4b A4)', async () => {
    const p = lastGoodPath(tmp());
    writeFileSync(p, JSON.stringify({ version: 1, pad: ' '.repeat(MAX_LAST_GOOD_FILE_BYTES) }));
    expect(await readLastGood(p)).toBeNull();
  });

  it('a corrupt file reads as null', async () => {
    const p = lastGoodPath(tmp());
    writeFileSync(p, '{not json');
    expect(await readLastGood(p)).toBeNull();
  });
});
