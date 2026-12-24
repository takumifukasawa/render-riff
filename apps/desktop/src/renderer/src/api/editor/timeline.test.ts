import { describe, expect, it } from 'vitest';
import { createTimelineAsset } from '@render-riff/timeline';
import type { TimelineFileEntry } from '../../../../shared/timeline-files';
import {
  applyTimelineSnapshot,
  createTimelineDocs,
  editTimelineDoc,
  timelineDoc,
  type TimelineDocs,
} from '../../timeline/docs';
import { createApiHandlerRegistry, dispatchApiCall } from 'app-mcp-bridge/window';
import { registerEditorTimelineHandlers } from './timeline';

/** TB3 (decision 0029 §3): timeline.list / get answer from the editor's documents. */
function fixture(withDocs = true) {
  const docs = createTimelineDocs({
    save: () => new Promise(() => {}), // never answers: an edit stays unsaved
    log: () => {},
    setTimer: () => 0,
    clearTimer: () => {},
  });
  const intro = createTimelineAsset(48_000);
  const entries: TimelineFileEntry[] = [
    { name: 'zeta', status: 'bad', problems: ['duration must be > 0'], kept: true, rev: 1 },
    { name: 'intro', status: 'ok', timeline: intro, rev: 2 },
    { name: 'locked', status: 'unreadable', problem: 'EACCES', rev: 3 },
  ];
  applyTimelineSnapshot(docs, { seq: 3, timelines: entries });
  const reg = createApiHandlerRegistry('editor');
  const src: TimelineDocs | null = withDocs ? docs : null;
  registerEditorTimelineHandlers(reg, () => src);
  const call = (method: string, params?: unknown) =>
    dispatchApiCall(reg, { id: 1, method, params });
  return { call, docs, intro };
}

describe('editor timeline handlers (TB3)', () => {
  it('list is sorted, summarizes and says unsaved', async () => {
    const f = fixture();
    expect(await f.call('timeline.list')).toMatchObject({
      ok: true,
      result: {
        snapshot: f.docs.rev,
        timelines: [
          {
            name: 'intro',
            status: 'ok',
            tickResolution: 24000,
            duration: 48000,
            tracks: 0,
            unsaved: false,
          },
          { name: 'locked', status: 'unreadable', problem: 'EACCES' },
          { name: 'zeta', status: 'bad', problems: ['duration must be > 0'] },
        ],
      },
    });
    editTimelineDoc(f.docs, 'intro', [{ op: 'set', path: ['duration'], value: 96_000 }]);
    expect(await f.call('timeline.list')).toMatchObject({
      result: { timelines: [{ name: 'intro', duration: 96_000, unsaved: true }, {}, {}] },
    });
  });

  it("get returns the editor's document (an edit shows at once), the problems, or invalid", async () => {
    const f = fixture();
    expect(await f.call('timeline.get', { name: 'intro' })).toMatchObject({
      result: { name: 'intro', status: 'ok', timeline: f.intro, unsaved: false },
    });
    editTimelineDoc(f.docs, 'intro', [{ op: 'set', path: ['duration'], value: 72_000 }]);
    const got = (await f.call('timeline.get', { name: 'intro' })) as {
      result: { timeline: unknown; unsaved: boolean };
    };
    expect(got.result.timeline).toBe(timelineDoc(f.docs, 'intro'));
    expect(got.result.unsaved).toBe(true);
    expect(await f.call('timeline.get', { name: 'zeta' })).toMatchObject({
      result: { status: 'bad', problems: ['duration must be > 0'] },
    });
    const miss = await f.call('timeline.get', { name: 'nope' });
    expect(miss).toMatchObject({ ok: false, error: { code: 'invalid' } });
    expect(JSON.stringify(miss)).toContain('intro, locked, zeta');
    expect(await f.call('timeline.get', {})).toMatchObject({
      ok: false,
      error: { code: 'invalid' },
    });
  });

  it('without documents (no preload API): an empty list, snapshot 0', async () => {
    const f = fixture(false);
    expect(await f.call('timeline.list')).toMatchObject({
      ok: true,
      result: { snapshot: 0, timelines: [] },
    });
    expect(await f.call('timeline.get', { name: 'intro' })).toMatchObject({
      ok: false,
      error: { code: 'invalid' },
    });
  });
});

describe('timeline.list snapshot is the editor rev (RB1, 0029 §3)', () => {
  it('grows on an editor edit (not only on main snapshots)', async () => {
    const f = fixture();
    const before = (await f.call('timeline.list')) as { result: { snapshot: number } };
    expect(before.result.snapshot).toBeGreaterThan(0);
    editTimelineDoc(f.docs, 'intro', [{ op: 'set', path: ['duration'], value: 60_000 }]);
    const after = (await f.call('timeline.list')) as { result: { snapshot: number } };
    expect(after.result.snapshot).toBeGreaterThan(before.result.snapshot);
  });
});
