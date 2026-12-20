import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TIMELINE_FILE_SUFFIX,
  createTimelineAsset,
  serializeTimelineFile,
} from '@render-riff/timeline';
import {
  cacheChanged,
  createTimelineFile,
  defaultTimelineFor,
  scanTimelines,
  writeTimelineFile,
  type TimelineCache,
} from './timeline-files';

/** RB3: the temp names' random part, set by a test (else the real one). */
const nextIds: string[] = [];
vi.mock('node:crypto', async (orig) => {
  const real = await orig<typeof import('node:crypto')>();
  return { ...real, randomUUID: () => nextIds.shift() ?? real.randomUUID() };
});

/** TB2 (decision 0029 §2): main writes timeline files; the written signature goes into the cache. */
const dirs: string[] = [];
function project(): string {
  const d = mkdtempSync(join(tmpdir(), 'rr-timeline-write-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const quiet = () => {};
const file = (name: string) => `${name}${TIMELINE_FILE_SUFFIX}`;
const text = (duration: number) => serializeTimelineFile(createTimelineAsset(duration));

describe('writeTimelineFile', () => {
  it('writes the text through a temp file (no temp left) and returns the entry with a fresh rev', async () => {
    const root = project();
    const w = await writeTimelineFile(root, 'a', text(600));
    const p = join(root, 'timelines', file('a'));
    expect(readFileSync(p, 'utf8')).toBe(text(600));
    expect(readdirSync(join(root, 'timelines'))).toEqual([file('a')]);
    expect(w.entry.status).toBe('ok');
    expect(w.entry.status === 'ok' && w.entry.timeline.duration).toBe(600);
    const w2 = await writeTimelineFile(root, 'a', text(1200));
    expect(w2.entry.rev!).toBeGreaterThan(w.entry.rev!);
  });

  it('the written signature is what a scan sees: the scan reuses the entry (no re-read)', async () => {
    const root = project();
    const w = await writeTimelineFile(root, 'a', text(600));
    const cache: TimelineCache = new Map([['a', w]]);
    const next = await scanTimelines(root, cache, quiet);
    expect(next.get('a')).toBe(w);
    expect(cacheChanged(cache, next)).toBe(false);
  });

  it('save v1 -> save v2 -> a late scan (v1 echo) keeps v2 and reports no change', async () => {
    const root = project();
    let cache: TimelineCache = new Map();
    const v1 = await writeTimelineFile(root, 'a', text(600));
    cache = new Map(cache).set('a', v1);
    const v2 = await writeTimelineFile(root, 'a', text(1200));
    cache = new Map(cache).set('a', v2);
    const next = await scanTimelines(root, cache, quiet);
    expect(next.get('a')).toBe(v2);
    expect(cacheChanged(cache, next)).toBe(false);
  });

  it('an outside write after a save is read again (new signature, new rev)', async () => {
    const root = project();
    const w = await writeTimelineFile(root, 'a', text(600));
    const cache: TimelineCache = new Map([['a', w]]);
    writeFileSync(join(root, 'timelines', file('a')), text(1_200_000));
    const next = await scanTimelines(root, cache, quiet);
    expect(cacheChanged(cache, next)).toBe(true);
    expect(next.get('a')!.entry.rev!).toBeGreaterThan(w.entry.rev!);
  });

  it('refuses invalid text, a bad name and an oversized text without touching the disk', async () => {
    const root = project();
    await expect(writeTimelineFile(root, 'a', '{ nope')).rejects.toThrow(/not JSON/);
    await expect(writeTimelineFile(root, '../x', text(600))).rejects.toThrow(
      /invalid timeline name/,
    );
    await expect(writeTimelineFile(root, 'a', ' '.repeat(16 * 1024 * 1024 + 1))).rejects.toThrow(
      /larger than/,
    );
    expect(existsSync(join(root, 'timelines'))).toBe(false);
  });
});

describe('createTimelineFile', () => {
  it('RB3: a pre-placed entry at the temp name is never followed: another name is taken', async () => {
    const root = project();
    const outside = join(project(), 'victim.txt');
    writeFileSync(outside, 'keep');
    mkdirSync(join(root, 'timelines'));
    const p = join(root, 'timelines', file('a'));
    // the next temp name (any pid / counter) carries this id: put a link there
    nextIds.push('planted', 'fresh');
    // the link has to match the full temp name: every counter value the module may use, with and
    // without the random part
    for (let n = 1; n <= 64; n++) {
      symlinkSync(outside, `${p}.${process.pid}.${n}.planted.tmp`);
      symlinkSync(outside, `${p}.${process.pid}.${n}.tmp`);
    }
    await writeTimelineFile(root, 'a', text(600));
    expect(readFileSync(outside, 'utf8')).toBe('keep');
    expect(readFileSync(p, 'utf8')).toBe(text(600));
    expect(lstatSync(p).isSymbolicLink()).toBe(false);
    // the planted links are left alone (not ours), no temp of ours is left
    const left = readdirSync(join(root, 'timelines')).filter(
      (n) => !n.includes('planted') && !/\.\d+\.tmp$/.test(n),
    );
    expect(left).toEqual([file('a')]);
  });

  it('defaults: 600 frames at 60, 24000 ticks/s, subFrame', () => {
    const t = defaultTimelineFor({});
    expect(t.tickResolution).toBe(24_000);
    expect(t.displayRate).toEqual({ num: 60, den: 1 });
    expect(t.evaluation).toBe('subFrame');
    expect(t.duration).toBe(240_000);
    expect(defaultTimelineFor({ duration: 30, displayRate: { num: 30, den: 1 } }).duration).toBe(
      24_000,
    );
  });

  it('creates the file once; an existing file or a bad option is refused', async () => {
    const root = project();
    const c = await createTimelineFile(root, 'intro', {});
    expect(c.entry.status).toBe('ok');
    expect(readFileSync(join(root, 'timelines', file('intro')), 'utf8')).toBe(
      serializeTimelineFile(defaultTimelineFor({})),
    );
    await expect(createTimelineFile(root, 'intro', {})).rejects.toThrow(/already exists/);
    await expect(createTimelineFile(root, 'b', { duration: 0 })).rejects.toThrow(/duration/);
    await expect(
      createTimelineFile(root, 'b', { displayRate: { num: 0, den: 1 } as never }),
    ).rejects.toThrow(/displayRate/);
    const scanned = await scanTimelines(root, new Map([['intro', c]]), quiet);
    expect(scanned.get('intro')).toBe(c);
  });
});
