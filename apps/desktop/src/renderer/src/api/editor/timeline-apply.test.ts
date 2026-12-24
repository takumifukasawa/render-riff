import { describe, expect, it } from 'vitest';
import {
  MAX_TIMELINE_FILE_BYTES,
  createTimelineAsset,
  serializeTimelineFile,
  type TimelineAsset,
} from '@render-riff/timeline';
import { fullTimeline } from '@render-riff/timeline/src/test-fixtures';
import type { TimelineFileEntry } from '../../../../shared/timeline-files';
import {
  applyTimelineSnapshot,
  beginTimelineDocTx,
  createTimelineDocs,
  subscribeTimelineDocs,
  timelineDoc,
  undoTimelineDoc,
  type TimelineDocsChange,
} from '../../timeline/docs';
import { createApiHandlerRegistry, dispatchApiCall } from 'app-mcp-bridge/window';
import { TIMELINE_APPLY_MAX_LABEL } from '../../../../shared/api/methods-timeline';
import { registerEditorTimelineHandlers, type EditorTimelineEditing } from './timeline';

/** TB5 (decision 0029 §4): timeline.apply / timeline.create on the editor's documents. */
function fixture(opts: { createFails?: string; notReady?: boolean } = {}) {
  const logs: string[] = [];
  const docs = createTimelineDocs({
    save: () => new Promise(() => {}),
    get: () => Promise.resolve({ seq: 9, timelines: files }),
    log: (_l, m) => void logs.push(m),
    setTimer: () => 0,
    clearTimer: () => {},
  });
  const files: TimelineFileEntry[] = [
    { name: 'intro', status: 'ok', timeline: fullTimeline(), rev: 1 },
    { name: 'zeta', status: 'bad', problems: ['duration must be > 0'], kept: true, rev: 2 },
  ];
  applyTimelineSnapshot(docs, { seq: 1, timelines: files });
  let seq = 40;
  const changes: TimelineDocsChange[] = [];
  subscribeTimelineDocs(docs, (c) => {
    changes.push(c);
    if (c.kind === 'ops') seq++;
  });
  const created: [string, unknown][] = [];
  const ed: EditorTimelineEditing = {
    ready: () => !opts.notReady,
    seq: () => {
      if (opts.notReady) throw new Error('seq read before the scene loaded');
      return seq;
    },
    create: (name, o) => {
      if (opts.createFails) return Promise.reject(new Error(opts.createFails));
      created.push([name, o]);
      files.push({ name, status: 'ok', timeline: createTimelineAsset(600), rev: 5 });
      return Promise.resolve({ rev: 5 });
    },
  };
  const reg = createApiHandlerRegistry('editor');
  registerEditorTimelineHandlers(reg, () => docs, ed);
  const call = (method: string, params?: unknown) =>
    dispatchApiCall(reg, { id: 1, method, params });
  return { call, docs, logs, created, changes };
}

const dur = (d: number) => ({ op: 'set', path: ['duration'], value: d });
const fail = (r: unknown) =>
  (r as { ok: false; error: { code: string; message: string; data?: Record<string, unknown> } })
    .error;

describe('timeline.apply (TB5)', () => {
  it('applies ops as one undo step and returns the seq', async () => {
    const f = fixture();
    const r = await f.call('timeline.apply', {
      name: 'intro',
      label: 'Longer',
      ops: [dur(300_000), { op: 'set', path: ['tracks', 'cam-move', 'binding'], value: 'Cam 2' }],
    });
    expect(r).toMatchObject({ ok: true, result: { seq: 41, opCount: 2 } });
    expect(timelineDoc(f.docs, 'intro')!.duration).toBe(300_000);
    undoTimelineDoc(f.docs, 'intro'); // one step undoes both
    expect(timelineDoc(f.docs, 'intro')!.duration).toBe(240_000);
    expect((timelineDoc(f.docs, 'intro')!.tracks[0] as { binding?: string }).binding).toBe(
      'Main Camera',
    );
  });

  it('refuses the root replacement, bad shapes and too many ops with the path', async () => {
    const f = fixture();
    for (const [ops, path] of [
      [[{ op: 'set', path: [], value: {} }], ['ops', 0, 'path']],
      [[{ op: 'nope', path: ['duration'] }], ['ops', 0, 'op']],
      [[{ op: 'set', path: ['duration'] }], ['ops', 0, 'value']],
      [[{ op: 'remove', path: ['duration'], value: 1 }], ['ops', 0, 'value']],
      [[{ op: 'insert', path: ['tracks'], index: -1, value: {} }], ['ops', 0, 'index']],
      [
        [dur(1), 5],
        ['ops', 1],
      ],
      [[], ['ops']],
      [new Array<unknown>(5001).fill(dur(1)), ['ops']],
    ] as const) {
      const e = fail(await f.call('timeline.apply', { name: 'intro', ops }));
      expect(e.code, JSON.stringify(path)).toBe('invalid');
      expect(e.data?.['path']).toEqual(path);
    }
    expect(timelineDoc(f.docs, 'intro')!.duration).toBe(240_000);
  });

  it('an op that does not apply names its index; nothing of the batch applies', async () => {
    const f = fixture();
    const e = fail(
      await f.call('timeline.apply', {
        name: 'intro',
        ops: [dur(300_000), { op: 'set', path: ['tracks', 'nope', 'binding'], value: 'x' }],
      }),
    );
    expect(e).toMatchObject({ code: 'invalid', data: { path: ['ops', 1] } });
    expect(e.message).toContain('op 1');
    expect(timelineDoc(f.docs, 'intro')!.duration).toBe(240_000);
    expect(f.logs.join('\n')).toContain('was not applied to timeline intro');
  });

  it('a result that does not validate comes back with the problems', async () => {
    const f = fixture();
    const e = fail(await f.call('timeline.apply', { name: 'intro', ops: [dur(-5)] }));
    expect(e.code).toBe('invalid');
    expect(e.data?.['path']).toEqual(['ops']);
    expect((e.data?.['problems'] as { path: string; message: string }[]).length).toBeGreaterThan(0);
    expect(timelineDoc(f.docs, 'intro')!.duration).toBe(240_000);
  });

  it('sets tempo / audio.volume and refuses out-of-range values (0037 §1)', async () => {
    const f = fixture();
    const ok = await f.call('timeline.apply', {
      name: 'intro',
      ops: [
        { op: 'set', path: ['tempo'], value: { bpm: 128, beatsPerBar: 4 } },
        { op: 'set', path: ['audio', 'volume'], value: 0.25 },
      ],
    });
    expect(ok).toMatchObject({ ok: true });
    expect(timelineDoc(f.docs, 'intro')!.tempo).toEqual({ bpm: 128, beatsPerBar: 4 });
    expect(timelineDoc(f.docs, 'intro')!.audio?.volume).toBe(0.25);
    for (const [op, where] of [
      [{ op: 'set', path: ['tempo', 'bpm'], value: 1000 }, '$.tempo.bpm'],
      [{ op: 'set', path: ['tempo', 'beatsPerBar'], value: 33 }, '$.tempo.beatsPerBar'],
      [{ op: 'set', path: ['audio', 'volume'], value: -1 }, '$.audio.volume'],
    ] as const) {
      const e = fail(await f.call('timeline.apply', { name: 'intro', ops: [op] }));
      expect(e.code).toBe('invalid');
      expect((e.data?.['problems'] as { path: string }[]).map((p) => p.path)).toContain(where);
    }
    expect(timelineDoc(f.docs, 'intro')!.tempo?.bpm).toBe(128);
  });

  it('unknown / missing name, a bad file on disk and an open transaction', async () => {
    const f = fixture();
    const miss = fail(await f.call('timeline.apply', { name: 'nope', ops: [dur(1)] }));
    expect(miss).toMatchObject({ code: 'invalid', data: { path: ['name'] } });
    expect(miss.message).toContain('intro');
    expect(fail(await f.call('timeline.apply', { ops: [dur(1)] })).data?.['path']).toEqual([
      'name',
    ]);
    const badFile = fail(await f.call('timeline.apply', { name: 'zeta', ops: [dur(1)] }));
    expect(badFile).toMatchObject({ code: 'invalid', data: { path: ['name'], status: 'bad' } });
    expect(badFile.message).toContain('duration must be > 0');
    beginTimelineDocTx(f.docs, 'intro', 'replace');
    expect(fail(await f.call('timeline.apply', { name: 'intro', ops: [dur(1)] })).code).toBe(
      'busy',
    );
  });

  it('without documents: noEditor', async () => {
    const reg = createApiHandlerRegistry('editor');
    registerEditorTimelineHandlers(reg, () => null, {
      seq: () => 0,
      create: () => Promise.reject(),
    });
    const r = await dispatchApiCall(reg, {
      id: 1,
      method: 'timeline.apply',
      params: { name: 'a', ops: [dur(1)] },
    });
    expect(fail(r).code).toBe('noEditor');
  });
});

describe('timeline.create (TB5)', () => {
  it('creates through main, learns the file and returns the seq', async () => {
    const f = fixture();
    const r = await f.call('timeline.create', { name: 'outro', duration: 120 });
    expect(r).toMatchObject({ ok: true, result: { seq: 40, name: 'outro' } });
    expect(f.created).toEqual([['outro', { duration: 120 }]]);
    expect(timelineDoc(f.docs, 'outro')).not.toBeNull();
    expect(f.changes.some((c) => c.kind === 'added' && c.name === 'outro')).toBe(true);
    expect(await f.call('timeline.apply', { name: 'outro', ops: [dur(1200)] })).toMatchObject({
      ok: true,
    });
  });

  it('passes displayRate and refuses bad arguments / existing names with the path', async () => {
    const f = fixture();
    await f.call('timeline.create', { name: 'r', displayRate: { num: 30, den: 1 } });
    expect(f.created[0]).toEqual(['r', { displayRate: { num: 30, den: 1 } }]);
    for (const [params, path] of [
      [{ name: 'bad/name' }, ['name']],
      [{ name: 'intro' }, ['name']],
      [{ name: 'x', duration: 0 }, ['duration']],
      [{ name: 'x', duration: 1.5 }, ['duration']],
      [{ name: 'x', displayRate: { num: 0, den: 1 } }, ['displayRate']],
    ] as const) {
      const e = fail(await f.call('timeline.create', params));
      expect(e.code).toBe('invalid');
      expect(e.data?.['path']).toEqual(path);
    }
    expect(f.created).toHaveLength(1);
  });

  it("main's refusal (an existing file on disk, ...) is invalid with its reason", async () => {
    const f = fixture({
      createFails: "Error invoking remote method 'timeline:create': Error: EEXIST",
    });
    const e = fail(await f.call('timeline.create', { name: 'fresh' }));
    expect(e).toMatchObject({ code: 'invalid', data: { path: ['name'] } });
    expect(e.message).toContain('EEXIST');
    expect(e.message).not.toContain('Error invoking');
  });
});

describe('timeline.apply / create before the scene loads (RB1)', () => {
  it('refuses with noEditor BEFORE applying, so a retry does not double the edit', async () => {
    const f = fixture({ notReady: true });
    const e = fail(await f.call('timeline.apply', { name: 'intro', ops: [dur(300_000)] }));
    expect(e.code).toBe('noEditor');
    expect(timelineDoc(f.docs, 'intro')!.duration).toBe(240_000);
    expect(f.changes.filter((c) => c.kind === 'ops')).toEqual([]);
  });

  it('timeline.create does not make the file', async () => {
    const f = fixture({ notReady: true });
    const e = fail(await f.call('timeline.create', { name: 'fresh' }));
    expect(e.code).toBe('noEditor');
    expect(f.created).toEqual([]);
  });
});

describe('timeline.apply limits (RB1)', () => {
  const bigTrack = (id: string, n: number) => ({
    id,
    kind: 'param',
    param: 'post.bloom',
    clips: [
      {
        id: `${id}-c`,
        start: 0,
        duration: n * 10 + 10,
        curves: [
          {
            keys: Array.from({ length: n }, (_, i) => ({
              tick: i * 10,
              value: i + 0.123456789,
              interpolation: 'linear',
            })),
          },
        ],
      },
    ],
  });

  it('refuses a result larger than the 16 MB file limit; nothing applies', async () => {
    const base = createTimelineAsset(100_000_000);
    const tracks: unknown[] = [];
    base.tracks = tracks as TimelineAsset['tracks'];
    while (serializeTimelineFile(base).length < MAX_TIMELINE_FILE_BYTES - 1_000_000)
      tracks.push(bigTrack(`t${tracks.length}`, 50_000));
    const logs: string[] = [];
    const docs = createTimelineDocs({
      save: () => new Promise(() => {}),
      log: (_l, m) => void logs.push(m),
      setTimer: () => 0,
      clearTimer: () => {},
    });
    applyTimelineSnapshot(docs, {
      seq: 1,
      timelines: [{ name: 'big', status: 'ok', timeline: base, rev: 1 }],
    });
    const reg = createApiHandlerRegistry('editor');
    registerEditorTimelineHandlers(reg, () => docs, {
      seq: () => 1,
      create: () => Promise.reject(),
    });
    const r = await dispatchApiCall(reg, {
      id: 1,
      method: 'timeline.apply',
      params: {
        name: 'big',
        ops: [{ op: 'insert', path: ['tracks'], value: bigTrack('more', 40_000) }],
      },
    });
    const e = fail(r);
    expect(e.code).toBe('invalid');
    expect(e.data?.['path']).toEqual(['ops']);
    expect(e.message).toMatch(/16 MB/);
    expect(timelineDoc(docs, 'big')!.tracks).toHaveLength(tracks.length);
    expect(logs.join('\n')).toMatch(/was not applied/);
  });

  it(`caps the label at ${TIMELINE_APPLY_MAX_LABEL} characters`, async () => {
    const f = fixture();
    const long = 'x'.repeat(TIMELINE_APPLY_MAX_LABEL + 1);
    const e = fail(await f.call('timeline.apply', { name: 'intro', label: long, ops: [dur(1)] }));
    expect(e).toMatchObject({ code: 'invalid', data: { path: ['label'] } });
    expect(timelineDoc(f.docs, 'intro')!.duration).toBe(240_000);
    const okLabel = 'y'.repeat(TIMELINE_APPLY_MAX_LABEL);
    expect(
      await f.call('timeline.apply', { name: 'intro', label: okLabel, ops: [dur(300_000)] }),
    ).toMatchObject({ ok: true });
  });
});

describe('timeline.apply refusals all go to the Console (RB1, 0029 §4)', () => {
  it('shape, label and name refusals are logged once each', async () => {
    const f = fixture();
    await f.call('timeline.apply', { name: 'intro', ops: [] });
    await f.call('timeline.apply', { name: 'intro', label: '', ops: [dur(1)] });
    await f.call('timeline.apply', { name: 'nope', ops: [dur(1)] });
    await f.call('timeline.apply', { name: 'intro', ops: [dur(-5)] });
    expect(f.logs).toHaveLength(4);
    expect(f.logs[0]).toMatch(/not applied to timeline intro: ops must be a non-empty array/);
    expect(f.logs[2]).toMatch(/not applied to timeline nope: no timeline "nope"/);
  });
});
