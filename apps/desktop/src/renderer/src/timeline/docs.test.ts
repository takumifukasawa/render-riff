import { describe, expect, it } from 'vitest';
import {
  TAKEOVER_LABEL,
  applyDocOps,
  createTimelineAsset,
  serializeTimelineFile,
  type DocOp,
  type TimelineAsset,
} from '@render-riff/timeline';
import type { TimelineFileEntry, TimelineSnapshot } from '../../../shared/timeline-files';
import {
  applyTimelineSnapshot,
  beginTimelineDocTx,
  cancelTimelineDocTx,
  commitTimelineDocTx,
  createTimelineDocs,
  editTimelineDoc,
  flushTimelineDocs,
  redoTimelineDoc,
  reloadTimelineDocFromDisk,
  replaceTimelineDocTx,
  subscribeTimelineDocs,
  timelineDoc,
  timelineDocBanner,
  timelineDocFile,
  timelineDocStatus,
  undoTimelineDoc,
  TIMELINE_AUTOSAVE_MS,
  TIMELINE_SAVE_RETRY_MS,
  timelineSaveRetryMs,
  TIMELINE_BAD_FILE_BANNER,
  type TimelineDocs,
  type TimelineDocsChange,
} from './docs';

/** TB2 (decision 0029 §2): the editor's timeline store, its saves, echoes and takeovers. */

type Deferred = { name: string; text: string; resolve(rev: number): void; reject(e: Error): void };

function harness(opts: { get?: () => Promise<TimelineSnapshot> } = {}) {
  const saves: Deferred[] = [];
  const logs: { level: string; message: string }[] = [];
  const timers = new Map<number, { cb: () => void; ms: number }>();
  let nextTimer = 1;
  const changes: TimelineDocsChange[] = [];
  const docs = createTimelineDocs({
    save: (name, text) =>
      new Promise((res, rej) =>
        saves.push({ name, text, resolve: (rev) => res({ rev }), reject: rej }),
      ),
    get: opts.get,
    log: (level, message) => logs.push({ level, message }),
    setTimer: (cb, ms) => {
      const id = nextTimer++;
      timers.set(id, { cb, ms });
      return id;
    },
    clearTimer: (t) => timers.delete(t as number),
  });
  subscribeTimelineDocs(docs, (c) => changes.push(c));
  /** Run the armed autosave timers. */
  const tick = () => {
    const all = [...timers.entries()];
    timers.clear();
    for (const [, t] of all) {
      expect(t.ms).toBe(TIMELINE_AUTOSAVE_MS);
      t.cb();
    }
  };
  return { docs, saves, logs, timers, changes, tick };
}

const asset = (duration: number): TimelineAsset => createTimelineAsset(duration);
const ok = (name: string, rev: number, timeline: TimelineAsset): TimelineFileEntry => ({
  name,
  status: 'ok',
  timeline,
  rev,
});
const snap = (seq: number, ...timelines: TimelineFileEntry[]): TimelineSnapshot => ({
  seq,
  timelines,
});
const setDuration = (d: number): DocOp[] => [{ op: 'set', path: ['duration'], value: d }];
const flushMicro = () => new Promise((r) => setTimeout(r, 0));

function loaded(h: ReturnType<typeof harness>, duration = 600): TimelineDocs {
  applyTimelineSnapshot(h.docs, snap(1, ok('a', 1, asset(duration))));
  return h.docs;
}

describe('TimelineDocs: store and status', () => {
  it('TB5: the first snapshot emits loaded once, also with 0 files; later ones do not', () => {
    const h = harness();
    applyTimelineSnapshot(h.docs, snap(1));
    expect(h.changes.filter((c) => c.kind === 'loaded')).toHaveLength(1);
    applyTimelineSnapshot(h.docs, snap(2, ok('a', 1, asset(600))));
    expect(h.changes.filter((c) => c.kind === 'loaded')).toHaveLength(1);
  });

  it('a snapshot adds a document per valid file, saved, with its own history', () => {
    const h = harness();
    applyTimelineSnapshot(h.docs, snap(1, ok('a', 1, asset(600)), ok('b', 2, asset(900))));
    expect(timelineDoc(h.docs, 'a')!.duration).toBe(600);
    expect(timelineDoc(h.docs, 'b')!.duration).toBe(900);
    expect(timelineDocStatus(h.docs, 'a')).toBe('saved');
    expect(timelineDocFile(h.docs, 'a')!.history).not.toBe(timelineDocFile(h.docs, 'b')!.history);
    expect(h.changes.flatMap((c) => (c.kind === 'added' ? [c.name] : []))).toEqual(['a', 'b']);
  });

  it('an edit is unsaved until its save is answered; an open transaction counts as unsaved', async () => {
    const h = harness();
    const docs = loaded(h);
    expect(editTimelineDoc(docs, 'a', setDuration(700)).ok).toBe(true);
    expect(timelineDocStatus(docs, 'a')).toBe('unsaved');
    h.tick();
    expect(timelineDocStatus(docs, 'a')).toBe('saving');
    h.saves[0]!.resolve(10);
    await flushMicro();
    expect(timelineDocStatus(docs, 'a')).toBe('saved');

    expect(beginTimelineDocTx(docs, 'a', 'replace')).toBe(true);
    expect(timelineDocStatus(docs, 'a')).toBe('unsaved'); // nothing moved yet
    cancelTimelineDocTx(docs, 'a');
    expect(timelineDocStatus(docs, 'a')).toBe('saved'); // cancel returns the saved document
  });

  it('an invalid edit changes nothing and arms nothing', () => {
    const h = harness();
    const docs = loaded(h);
    expect(editTimelineDoc(docs, 'a', setDuration(-1)).ok).toBe(false);
    expect(timelineDocStatus(docs, 'a')).toBe('saved');
    expect(h.timers.size).toBe(0);
  });

  it('undo / redo are per file and report mirror ops', () => {
    const h = harness();
    applyTimelineSnapshot(h.docs, snap(1, ok('a', 1, asset(600)), ok('b', 2, asset(600))));
    editTimelineDoc(h.docs, 'a', setDuration(700));
    editTimelineDoc(h.docs, 'b', setDuration(800));
    expect(undoTimelineDoc(h.docs, 'a')).toEqual(setDuration(600));
    expect(timelineDoc(h.docs, 'b')!.duration).toBe(800);
    expect(redoTimelineDoc(h.docs, 'a')).toEqual(setDuration(700));
    const ops = h.changes.filter((c) => c.kind === 'ops');
    expect(ops.map((c) => c.kind === 'ops' && [c.name, c.source])).toEqual([
      ['a', 'edit'],
      ['b', 'edit'],
      ['a', 'undo'],
      ['a', 'redo'],
    ]);
  });
});

describe('TimelineDocs: commit refused by the full check (TB7c)', () => {
  it('returns the problems, restores the start document and sends the mirror back (no throw)', () => {
    const h = harness();
    const docs = loaded(h);
    const start = timelineDoc(docs, 'a')!;
    // a mirror fed only by the emitted ops
    let mirror: unknown = start;
    subscribeTimelineDocs(docs, (c) => {
      if (c.kind !== 'ops') return;
      const r = applyDocOps(mirror, c.ops);
      expect(r.ok).toBe(true);
      if (r.ok) mirror = r.doc;
    });
    expect(beginTimelineDocTx(docs, 'a', 'replace')).toBe(true);
    expect(replaceTimelineDocTx(docs, 'a', setDuration(650)).ok).toBe(true);
    expect((mirror as TimelineAsset).duration).toBe(650);
    // the incremental move check accepted it; the full check (run by the commit) does not
    timelineDocFile(docs, 'a')!.history!.check = () => [{ path: 'duration', message: 'nope' }];
    const r = commitTimelineDocTx(docs, 'a');
    expect(r).toEqual({ ok: false, problems: [{ path: 'duration', message: 'nope' }] });
    expect(timelineDoc(docs, 'a')).toBe(start);
    expect(mirror).toEqual(start);
    expect(timelineDocFile(docs, 'a')!.history!.tx).toBeNull();
    expect(timelineDocFile(docs, 'a')!.history!.undo).toHaveLength(0);
    expect(timelineDocStatus(docs, 'a')).toBe('saved');
  });

  it('an accepted commit returns its step', () => {
    const h = harness();
    const docs = loaded(h);
    beginTimelineDocTx(docs, 'a', 'replace', 'Drag');
    replaceTimelineDocTx(docs, 'a', setDuration(650));
    const r = commitTimelineDocTx(docs, 'a');
    expect(r.ok && r.step?.label).toBe('Drag');
    expect(timelineDoc(docs, 'a')!.duration).toBe(650);
  });
});

describe('TimelineDocs: autosave', () => {
  it('saves 400 ms after the last change with the canonical text; one save for a burst', () => {
    const h = harness();
    const docs = loaded(h);
    editTimelineDoc(docs, 'a', setDuration(700));
    editTimelineDoc(docs, 'a', setDuration(800));
    expect(h.timers.size).toBe(1);
    h.tick();
    expect(h.saves).toHaveLength(1);
    expect(h.saves[0]!.text).toBe(serializeTimelineFile({ ...asset(600), duration: 800 }));
  });

  it('waits while a transaction is open; the commit arms it', () => {
    const h = harness();
    const docs = loaded(h);
    beginTimelineDocTx(docs, 'a', 'replace');
    for (let d = 601; d < 700; d++) replaceTimelineDocTx(docs, 'a', setDuration(d));
    expect(h.timers.size).toBe(0);
    commitTimelineDocTx(docs, 'a');
    expect(h.timers.size).toBe(1);
    h.tick();
    expect(h.saves).toHaveLength(1);
    expect(JSON.parse(h.saves[0]!.text).duration).toBe(699);
  });

  it('flush saves every unsaved file now, even mid-transaction, and reports a failure', async () => {
    const h = harness();
    applyTimelineSnapshot(h.docs, snap(1, ok('a', 1, asset(600)), ok('b', 2, asset(600))));
    editTimelineDoc(h.docs, 'a', setDuration(700));
    beginTimelineDocTx(h.docs, 'b', 'replace');
    replaceTimelineDocTx(h.docs, 'b', setDuration(900));
    const flushed = flushTimelineDocs(h.docs);
    expect(h.saves.map((s) => s.name)).toEqual(['a', 'b']);
    expect(h.timers.size).toBe(0);
    h.saves[0]!.resolve(5);
    h.saves[1]!.reject(new Error('disk full'));
    expect(await flushed).toBe(false);
    expect(h.logs.map((l) => l.level)).toEqual(['error']);
    expect(h.logs[0]!.message).toMatch(/timelines\/b\.timeline\.json: disk full/);
    // nothing new to save: a second flush sends nothing for a
    void flushTimelineDocs(h.docs);
    expect(h.saves.filter((s) => s.name === 'a')).toHaveLength(1);
  });
});

describe('TimelineDocs: echoes', () => {
  it('save v1 -> save v2 -> the echo of v1 arrives late: the doc stays at v2, no step, nothing logged', async () => {
    const h = harness();
    const docs = loaded(h);
    editTimelineDoc(docs, 'a', setDuration(700)); // v1
    h.tick();
    editTimelineDoc(docs, 'a', setDuration(800)); // v2
    h.tick();
    const v1 = h.saves[0]!;
    // v1's echo arrives before any answer (the rev is not known yet): the hash fallback
    applyTimelineSnapshot(docs, snap(2, ok('a', 5, JSON.parse(v1.text) as TimelineAsset)));
    v1.resolve(5);
    h.saves[1]!.resolve(6);
    await flushMicro();
    // and again, late, after both answers (rev already seen)
    applyTimelineSnapshot(docs, snap(3, ok('a', 5, JSON.parse(v1.text) as TimelineAsset)));
    expect(timelineDoc(docs, 'a')!.duration).toBe(800);
    const f = timelineDocFile(docs, 'a')!;
    expect(f.history!.undo.map((s) => s.kind)).toEqual(['edit', 'edit']);
    expect(timelineDocStatus(docs, 'a')).toBe('saved');
    expect(h.logs).toEqual([]);
    expect(h.changes.filter((c) => c.kind === 'ops' && c.source === 'takeover')).toEqual([]);
  });

  it('a snapshot older than the last one applied is dropped', () => {
    const h = harness();
    applyTimelineSnapshot(h.docs, snap(5, ok('a', 7, asset(600))));
    applyTimelineSnapshot(h.docs, snap(4, ok('a', 6, asset(1200))));
    expect(timelineDoc(h.docs, 'a')!.duration).toBe(600);
  });
});

describe('TimelineDocs: outside changes (takeover)', () => {
  it('with nothing unsaved: one undo step "Changed outside the app"; consecutive ones merge', () => {
    const h = harness();
    const docs = loaded(h);
    applyTimelineSnapshot(docs, snap(2, ok('a', 2, asset(1200))));
    applyTimelineSnapshot(docs, snap(3, ok('a', 3, asset(1800))));
    const hist = timelineDocFile(docs, 'a')!.history!;
    expect(timelineDoc(docs, 'a')!.duration).toBe(1800);
    expect(hist.undo.map((s) => s.label)).toEqual([TAKEOVER_LABEL]);
    expect(timelineDocStatus(docs, 'a')).toBe('saved');
    expect(h.timers.size).toBe(0); // the file already holds it
    undoTimelineDoc(docs, 'a');
    expect(timelineDoc(docs, 'a')!.duration).toBe(600);
    const takeovers = h.changes.filter((c) => c.kind === 'ops' && c.source === 'takeover');
    expect(takeovers).toHaveLength(2);
    expect(h.logs).toEqual([]);
  });

  it('an editor edit between two takeovers keeps them apart', () => {
    const h = harness();
    const docs = loaded(h);
    applyTimelineSnapshot(docs, snap(2, ok('a', 2, asset(1200))));
    editTimelineDoc(docs, 'a', setDuration(1300));
    h.tick();
    h.saves[0]!.resolve(3);
    return flushMicro().then(() => {
      applyTimelineSnapshot(docs, snap(3, ok('a', 4, asset(1800))));
      const labels = timelineDocFile(docs, 'a')!.history!.undo.map((s) => s.kind);
      expect(labels).toEqual(['takeover', 'edit', 'takeover']);
    });
  });

  it('with unsaved edits (or an open transaction) the editor wins, says so, and saves over the file', () => {
    const h = harness();
    const docs = loaded(h);
    editTimelineDoc(docs, 'a', setDuration(700));
    applyTimelineSnapshot(docs, snap(2, ok('a', 2, asset(1200))));
    expect(timelineDoc(docs, 'a')!.duration).toBe(700);
    expect(h.logs).toHaveLength(1);
    expect(h.logs[0]!.message).toMatch(/app's version is kept/);
    h.tick();
    expect(JSON.parse(h.saves[0]!.text).duration).toBe(700);

    const h2 = harness();
    const d2 = loaded(h2);
    beginTimelineDocTx(d2, 'a', 'replace');
    applyTimelineSnapshot(d2, snap(2, ok('a', 2, asset(1200))));
    expect(timelineDoc(d2, 'a')!.duration).toBe(600);
    expect(h2.logs).toHaveLength(1);
  });

  it('a bad file keeps the last valid version and history and shows the banner; a save clears it', async () => {
    const h = harness();
    const docs = loaded(h);
    editTimelineDoc(docs, 'a', setDuration(700));
    h.tick();
    h.saves[0]!.resolve(2);
    await flushMicro();
    applyTimelineSnapshot(
      docs,
      snap(2, { name: 'a', status: 'bad', problems: ['not JSON'], kept: true, rev: 3 }),
    );
    expect(timelineDoc(docs, 'a')!.duration).toBe(700);
    expect(timelineDocFile(docs, 'a')!.history!.undo).toHaveLength(1);
    expect(timelineDocBanner(docs, 'a')).toEqual({
      message: TIMELINE_BAD_FILE_BANNER,
      problems: ['not JSON'],
      action: 'reload',
    });
    expect(h.logs).toHaveLength(1);
    // the next edit overwrites the file; the banner goes once that save is answered
    editTimelineDoc(docs, 'a', setDuration(800));
    h.tick();
    expect(timelineDocBanner(docs, 'a')).not.toBeNull();
    h.saves[1]!.resolve(4);
    await flushMicro();
    expect(timelineDocBanner(docs, 'a')).toBeNull();
  });

  it('an unreadable file shows the banner too', () => {
    const h = harness();
    const docs = loaded(h);
    applyTimelineSnapshot(
      docs,
      snap(2, { name: 'a', status: 'unreadable', problem: 'EACCES', rev: 2 }),
    );
    expect(timelineDocBanner(docs, 'a')!.problems).toEqual(['EACCES']);
    expect(timelineDoc(docs, 'a')!.duration).toBe(600);
  });

  it('Reload from disk takes the file over (even with unsaved edits); still bad keeps the banner', async () => {
    let disk: TimelineSnapshot = snap(9, {
      name: 'a',
      status: 'bad',
      problems: ['x'],
      kept: true,
      rev: 3,
    });
    const h = harness({ get: async () => disk });
    const docs = loaded(h);
    applyTimelineSnapshot(docs, disk);
    editTimelineDoc(docs, 'a', setDuration(700));
    expect(await reloadTimelineDocFromDisk(docs, 'a')).toBe(false);
    expect(timelineDocBanner(docs, 'a')).not.toBeNull();
    disk = snap(10, ok('a', 4, asset(1500)));
    expect(await reloadTimelineDocFromDisk(docs, 'a')).toBe(true);
    expect(timelineDoc(docs, 'a')!.duration).toBe(1500);
    expect(timelineDocBanner(docs, 'a')).toBeNull();
    expect(timelineDocStatus(docs, 'a')).toBe('saved');
    expect(h.timers.size).toBe(0);
    undoTimelineDoc(docs, 'a');
    expect(timelineDoc(docs, 'a')!.duration).toBe(700); // the reload is an undo step
  });

  it('a file valid only later becomes a document; one bad from the start has the banner and no doc', () => {
    const h = harness();
    applyTimelineSnapshot(
      h.docs,
      snap(1, { name: 'a', status: 'bad', problems: ['p'], kept: true, rev: 1 }),
    );
    expect(timelineDoc(h.docs, 'a')).toBeNull();
    expect(timelineDocBanner(h.docs, 'a')).not.toBeNull();
    applyTimelineSnapshot(h.docs, snap(2, ok('a', 2, asset(600))));
    expect(timelineDoc(h.docs, 'a')!.duration).toBe(600);
    expect(timelineDocBanner(h.docs, 'a')).toBeNull();
    expect(timelineDocFile(h.docs, 'a')!.history!.undo).toEqual([]);
  });

  it('a deleted file drops the doc when nothing is unsaved, else keeps it', () => {
    const h = harness();
    applyTimelineSnapshot(h.docs, snap(1, ok('a', 1, asset(600)), ok('b', 2, asset(600))));
    editTimelineDoc(h.docs, 'b', setDuration(700));
    applyTimelineSnapshot(h.docs, snap(2));
    expect(timelineDoc(h.docs, 'a')).toBeNull();
    expect(timelineDoc(h.docs, 'b')!.duration).toBe(700);
    expect(h.changes.flatMap((c) => (c.kind === 'removed' ? [c.name] : []))).toEqual(['a']);
    expect(h.logs).toHaveLength(1);
  });
});

describe('TimelineDocs: the editor wins over an outside change (RB1, 0029 §2)', () => {
  it('during a transaction that is then cancelled: the doc stays unsaved and is saved over the file', async () => {
    const h = harness();
    const docs = loaded(h);
    beginTimelineDocTx(docs, 'a', 'replace');
    replaceTimelineDocTx(docs, 'a', setDuration(650));
    applyTimelineSnapshot(docs, snap(2, ok('a', 2, asset(1200))));
    expect(h.logs[0]!.message).toMatch(/overwrites the file at the next save/);
    cancelTimelineDocTx(docs, 'a');
    expect(timelineDoc(docs, 'a')!.duration).toBe(600);
    expect(timelineDocStatus(docs, 'a')).toBe('unsaved');
    h.tick();
    expect(h.saves).toHaveLength(1);
    expect(JSON.parse(h.saves[0]!.text).duration).toBe(600);
    expect(timelineDocStatus(docs, 'a')).toBe('saving');
    h.saves[0]!.resolve(3);
    await flushMicro();
    expect(timelineDocStatus(docs, 'a')).toBe('saved');
    expect(h.timers.size).toBe(0);
  });

  it('during a save in flight: once it is answered (older than the outside write) it saves again', async () => {
    const h = harness();
    const docs = loaded(h);
    editTimelineDoc(docs, 'a', setDuration(700));
    h.tick();
    applyTimelineSnapshot(docs, snap(2, ok('a', 3, asset(1200))));
    expect(timelineDoc(docs, 'a')!.duration).toBe(700);
    h.saves[0]!.resolve(2); // main wrote ours before the outside write
    await flushMicro();
    expect(timelineDocStatus(docs, 'a')).toBe('unsaved');
    h.tick();
    expect(h.saves).toHaveLength(2);
    expect(JSON.parse(h.saves[1]!.text).duration).toBe(700);
    h.saves[1]!.resolve(4);
    await flushMicro();
    expect(timelineDocStatus(docs, 'a')).toBe('saved');
  });

  it('a save answered after the outside write needs no second save', async () => {
    const h = harness();
    const docs = loaded(h);
    editTimelineDoc(docs, 'a', setDuration(700));
    h.tick();
    applyTimelineSnapshot(docs, snap(2, ok('a', 3, asset(1200))));
    h.saves[0]!.resolve(4);
    await flushMicro();
    expect(timelineDocStatus(docs, 'a')).toBe('saved');
    expect(h.timers.size).toBe(0);
  });

  it('a later outside change is not taken over while the file still differs', () => {
    const h = harness();
    const docs = loaded(h);
    beginTimelineDocTx(docs, 'a', 'replace');
    applyTimelineSnapshot(docs, snap(2, ok('a', 2, asset(1200))));
    cancelTimelineDocTx(docs, 'a');
    applyTimelineSnapshot(docs, snap(3, ok('a', 3, asset(1300))));
    expect(timelineDoc(docs, 'a')!.duration).toBe(600);
    expect(h.logs).toHaveLength(2);
  });
});

describe('TimelineDocs: a failed save (RB1)', () => {
  it('is retried with backoff without a new edit; the status is failed until a save succeeds', async () => {
    const h = harness();
    const docs = loaded(h);
    editTimelineDoc(docs, 'a', setDuration(700));
    h.tick();
    h.saves[0]!.reject(new Error('EACCES'));
    await flushMicro();
    expect(timelineDocStatus(docs, 'a')).toBe('failed');
    expect(h.logs).toHaveLength(1);
    expect(h.logs[0]).toMatchObject({ level: 'error' });
    expect(h.logs[0]!.message).toMatch(/Could not save timelines\/a\.timeline\.json: EACCES.*retr/);
    const delays = () => [...h.timers.values()].map((t) => t.ms);
    expect(delays()).toEqual([TIMELINE_SAVE_RETRY_MS[0]]);
    // the retry fails again: a longer wait
    [...h.timers.values()][0]!.cb();
    h.timers.clear();
    expect(h.saves).toHaveLength(2);
    expect(timelineDocStatus(docs, 'a')).toBe('saving');
    h.saves[1]!.reject(new Error('EACCES'));
    await flushMicro();
    expect(delays()).toEqual([TIMELINE_SAVE_RETRY_MS[1]]);
    [...h.timers.values()][0]!.cb();
    h.timers.clear();
    h.saves[2]!.resolve(3);
    await flushMicro();
    expect(timelineDocStatus(docs, 'a')).toBe('saved');
    expect(h.timers.size).toBe(0);
  });

  it('the wait stops growing at the last step', () => {
    const last = TIMELINE_SAVE_RETRY_MS[TIMELINE_SAVE_RETRY_MS.length - 1]!;
    expect(timelineSaveRetryMs(1)).toBe(TIMELINE_SAVE_RETRY_MS[0]);
    expect(timelineSaveRetryMs(99)).toBe(last);
  });
});

describe('TimelineDocs: takeover and Reload edge cases (RB1)', () => {
  it('an outside version the history refuses shows the banner (not "saved" while the file differs)', () => {
    const h = harness();
    const docs = loaded(h);
    const broken = { ...asset(600), duration: -5 } as TimelineAsset;
    applyTimelineSnapshot(docs, snap(2, ok('a', 2, broken)));
    expect(timelineDoc(docs, 'a')!.duration).toBe(600);
    const banner = timelineDocBanner(docs, 'a');
    expect(banner).not.toBeNull();
    expect(banner!.problems.length).toBeGreaterThan(0);
    expect(h.logs[0]!.message).toMatch(/not taken over/);
  });

  it('a failed Reload from disk resolves false and says why (no unhandled rejection)', async () => {
    const h = harness({ get: () => Promise.reject(new Error('ipc gone')) });
    const docs = loaded(h);
    await expect(reloadTimelineDocFromDisk(docs, 'a')).resolves.toBe(false);
    expect(h.logs.at(-1)!.message).toMatch(
      /Could not reload timelines\/a\.timeline\.json.*ipc gone/,
    );
  });

  it('a file dropped while Reload waits is left alone', async () => {
    let answer: (s: TimelineSnapshot) => void = () => {};
    const h = harness({ get: () => new Promise((r) => (answer = r)) });
    const docs = loaded(h);
    const pendingReload = reloadTimelineDocFromDisk(docs, 'a');
    applyTimelineSnapshot(docs, snap(2)); // deleted on disk, nothing unsaved: dropped
    expect(timelineDocFile(docs, 'a')).toBeNull();
    const before = h.changes.length;
    answer(snap(3, ok('a', 9, asset(900))));
    expect(await pendingReload).toBe(false);
    expect(h.changes.slice(before).filter((c) => c.kind === 'ops')).toEqual([]);
  });
});
