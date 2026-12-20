import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TIMELINE_FILE_SUFFIX } from '@render-riff/timeline';
import {
  cacheChanged,
  fileSignature,
  isTimelineWatchEvent,
  scanTimelines,
  snapshotFromCache,
  timelineNamesFrom,
} from './timeline-files';

const dirs: string[] = [];
function project(): string {
  const d = mkdtempSync(join(tmpdir(), 'rr-timeline-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const quiet = () => {};
const file = (name: string) => `${name}${TIMELINE_FILE_SUFFIX}`;
const ent = (name: string, isFile = true) => ({ name, isFile: () => isFile });

async function validText(): Promise<string> {
  const { createTimelineAsset, serializeTimelineFile } = await import('@render-riff/timeline');
  return serializeTimelineFile(createTimelineAsset(600));
}

describe('timelineNamesFrom', () => {
  it('keeps valid timeline files, sorted; drops folders, .bad copies and bad names', () => {
    expect(
      timelineNamesFrom([
        ent(file('b')),
        ent(file('a')),
        ent(`${file('a')}.bad`),
        ent(file('has space')),
        ent(file('dir'), false),
        ent('notes.txt'),
      ]),
    ).toEqual(['a', 'b']);
  });
});

describe('isTimelineWatchEvent', () => {
  it('accepts unknown names, the folder and timeline files; refuses .bad and temp files', () => {
    expect(isTimelineWatchEvent(null)).toBe(true);
    expect(isTimelineWatchEvent('timelines')).toBe(true);
    expect(isTimelineWatchEvent('main.timeline.json')).toBe(true);
    expect(isTimelineWatchEvent('timelines\\main.timeline.json')).toBe(true);
    expect(isTimelineWatchEvent('main.timeline.json.bad')).toBe(false);
    expect(isTimelineWatchEvent('main.timeline.json.1.2.tmp')).toBe(false);
    expect(isTimelineWatchEvent('project.json')).toBe(false);
  });
});

describe('cacheChanged', () => {
  it('differs in size, names or signature', () => {
    const e = { name: 'a', status: 'unreadable', problem: '' } as const;
    const a = new Map([['a', { sig: '1:1', entry: e }]]);
    expect(cacheChanged(a, new Map(a))).toBe(false);
    expect(cacheChanged(a, new Map([['a', { sig: '2:1', entry: e }]]))).toBe(true);
    expect(cacheChanged(a, new Map())).toBe(true);
    expect(fileSignature({ size: 3, mtimeMs: 4 })).toBe('3:4');
  });
});

describe('scanTimelines', () => {
  it('a missing timelines/ folder lists nothing and is not created', async () => {
    const root = project();
    const cache = await scanTimelines(root, new Map(), quiet);
    expect(snapshotFromCache(1, cache)).toEqual({ seq: 1, timelines: [] });
    expect(existsSync(join(root, 'timelines'))).toBe(false);
  });

  it('reads a valid file; a bad file is reported and copied to .bad (the file is untouched)', async () => {
    const root = project();
    mkdirSync(join(root, 'timelines'));
    writeFileSync(join(root, 'timelines', file('good')), await validText());
    writeFileSync(join(root, 'timelines', file('broken')), '{ nope');
    const snap = snapshotFromCache(1, await scanTimelines(root, new Map(), quiet));
    expect(snap.timelines.map((t) => [t.name, t.status])).toEqual([
      ['broken', 'bad'],
      ['good', 'ok'],
    ]);
    const bad = snap.timelines[0]!;
    expect(bad.status === 'bad' && bad.kept && bad.problems.length > 0).toBe(true);
    expect(readFileSync(join(root, 'timelines', `${file('broken')}.bad`), 'utf8')).toBe('{ nope');
    expect(readFileSync(join(root, 'timelines', file('broken')), 'utf8')).toBe('{ nope');
  });

  it('a dangling or live symlink at <file>.bad is refused: nothing is written through it', async () => {
    const root = project();
    mkdirSync(join(root, 'timelines'));
    const victim = join(root, 'victim.txt');
    const p = join(root, 'timelines', file('broken'));
    writeFileSync(p, '{ nope');
    symlinkSync(victim, `${p}.bad`); // dangling
    const snap = snapshotFromCache(1, await scanTimelines(root, new Map(), quiet));
    const e = snap.timelines[0]!;
    expect(e.status === 'bad' && e.kept).toBe(false);
    expect(existsSync(victim)).toBe(false);
    writeFileSync(victim, 'keep');
    const again = snapshotFromCache(2, await scanTimelines(root, new Map(), quiet));
    expect(again.timelines[0]!.status === 'bad' && again.timelines[0]!.kept).toBe(false);
    expect(readFileSync(victim, 'utf8')).toBe('keep');
  });

  it('a file caught half-written is read again before it counts as bad', async () => {
    const root = project();
    mkdirSync(join(root, 'timelines'));
    const p = join(root, 'timelines', file('a'));
    writeFileSync(p, '{ "version"');
    const good = await validText();
    setTimeout(() => writeFileSync(p, good), 60);
    const cache = await scanTimelines(root, new Map(), quiet);
    expect(cache.get('a')!.entry.status).toBe('ok');
    expect(existsSync(`${p}.bad`)).toBe(false);
  });

  it('a file above the size limit is bad without being parsed', async () => {
    const root = project();
    mkdirSync(join(root, 'timelines'));
    writeFileSync(join(root, 'timelines', file('big')), Buffer.alloc(16 * 1024 * 1024 + 1, 0x20));
    const snap = snapshotFromCache(1, await scanTimelines(root, new Map(), quiet));
    const e = snap.timelines[0]!;
    expect(e.status).toBe('bad');
    expect(e.status === 'bad' && e.problems[0]).toMatch(/too large/);
    expect(existsSync(join(root, 'timelines', `${file('big')}.bad`))).toBe(true);
  });

  it('an unchanged file is not read again; a changed one is', async () => {
    const root = project();
    mkdirSync(join(root, 'timelines'));
    const p = join(root, 'timelines', file('a'));
    writeFileSync(p, '{ nope');
    const first = await scanTimelines(root, new Map(), quiet);
    const again = await scanTimelines(root, first, quiet);
    expect(again.get('a')).toBe(first.get('a'));
    expect(cacheChanged(first, again)).toBe(false);
    writeFileSync(p, '{ nope, longer');
    const changed = await scanTimelines(root, again, quiet);
    expect(cacheChanged(again, changed)).toBe(true);
  });

  it.skipIf(process.platform === 'win32')(
    'a timelines/ link leading out of the project lists nothing',
    async () => {
      const root = project();
      const outside = project();
      writeFileSync(join(outside, file('x')), '{}');
      symlinkSync(outside, join(root, 'timelines'));
      expect((await scanTimelines(root, new Map(), quiet)).size).toBe(0);
    },
  );
});
