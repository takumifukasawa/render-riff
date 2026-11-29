import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_LAST_GOOD_FILE_BYTES } from '../shared/last-good';
import {
  lastGoodFile,
  lastGoodPath,
  migrateLastGood,
  readLastGood,
  writeLastGood,
} from './last-good-file';
import { LAST_GOOD_DIR, lastGoodKey } from './last-good-name';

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
    const p = lastGoodPath(join(dir, 'nested'), '/projects/a');
    expect(await readLastGood(p)).toBeNull();
    const doc = { version: 1 as const, sources: { a: 'x' }, params: { 'bloom.enabled': false } };
    await writeLastGood(p, doc);
    await writeLastGood(p, { ...doc, sources: { a: 'y' } });
    expect(await readLastGood(p)).toEqual({ ...doc, sources: { a: 'y' } });
    expect(readdirSync(join(dir, 'nested', LAST_GOOD_DIR))).toEqual([
      `${lastGoodKey('/projects/a')}.json`,
    ]);
  });

  it('a file over the size cap is not read (R411, review 4b A4)', async () => {
    const p = lastGoodPath(tmp(), '/p');
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, JSON.stringify({ version: 1, pad: ' '.repeat(MAX_LAST_GOOD_FILE_BYTES) }));
    expect(await readLastGood(p)).toBeNull();
  });

  it('a corrupt file reads as null', async () => {
    const p = lastGoodPath(tmp(), '/p');
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, '{not json');
    expect(await readLastGood(p)).toBeNull();
  });
});

describe('last-good per project (RV01, review try-out F1)', () => {
  const doc = (text: string) => ({
    version: 1 as const,
    sources: { 'default/acceleration': text },
    params: {},
  });

  it('two project folders never share a file', async () => {
    const ud = tmp();
    await writeLastGood(lastGoodPath(ud, '/p/a'), doc('A'));
    expect(lastGoodPath(ud, '/p/a')).not.toBe(lastGoodPath(ud, '/p/b'));
    expect(lastGoodPath(ud, '/p/a/')).toBe(lastGoodPath(ud, '/p/a')); // the resolved root is the key
    expect(await readLastGood(lastGoodPath(ud, '/p/b'))).toBeNull();
    expect((await readLastGood(lastGoodPath(ud, '/p/a')))?.sources).toEqual({
      'default/acceleration': 'A',
    });
  });

  it('the old single file moves to the first project that opens, once', async () => {
    const ud = tmp();
    writeFileSync(join(ud, 'last-good.json'), JSON.stringify(doc('OLD')));
    const a = await migrateLastGood(ud, '/p/a');
    expect(existsSync(join(ud, 'last-good.json'))).toBe(false);
    expect(JSON.parse(readFileSync(a, 'utf8')).sources['default/acceleration']).toBe('OLD');
    expect(await readLastGood(await migrateLastGood(ud, '/p/b'))).toBeNull(); // b never sees it
  });

  it('an existing per-project file is kept (the old file is not moved over it)', async () => {
    const ud = tmp();
    await writeLastGood(lastGoodPath(ud, '/p/a'), doc('NEW'));
    writeFileSync(join(ud, 'last-good.json'), JSON.stringify(doc('OLD')));
    expect(
      (await readLastGood(await lastGoodFile(ud, '/p/a')))?.sources['default/acceleration'],
    ).toBe('NEW');
    expect(existsSync(join(ud, 'last-good.json'))).toBe(true);
  });
});
