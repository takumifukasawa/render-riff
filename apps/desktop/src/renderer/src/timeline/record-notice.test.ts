import { describe, expect, it, vi } from 'vitest';
import { createTimelineAsset } from '@render-riff/timeline';
import { applyTimelineSnapshot, createTimelineDocs, editTimelineDoc, timelineDoc } from './docs';
import { publishRecordStep, type Recorder, type RecordStep } from './record-session';
import { createRecordState, type RecordState } from './record-state';
import {
  RECORD_NOTICE_MS,
  createRecordNoticeStore,
  dismissRecordNotice,
  recordNoticeUndoProblem,
  undoRecordNotice,
  watchRecordKeys,
} from './record-notice';

/**
 * TBR4 (decision 0031 U3 b): "Keyed <Field> at f<frame>" with an Undo. The Undo of exactly that
 * key (review state M1) runs on real record steps in record-session.test.ts.
 */

const RES = 24000; // the default display rate is 60 fps -> 400 ticks per frame

function fixture() {
  const docs = createTimelineDocs({
    save: () => new Promise(() => {}),
    log: () => {},
    setTimer: () => 0,
    clearTimer: () => {},
  });
  applyTimelineSnapshot(docs, {
    seq: 1,
    timelines: [{ name: 'intro', status: 'ok', timeline: createTimelineAsset(RES), rev: 1 }],
  });
  const state: RecordState = createRecordState();
  state.on = true;
  state.file = 'intro';
  const rec = {
    echoes: [],
    listeners: new Set<() => void>(),
    stepListeners: new Set(),
    rev: 0,
  } as unknown as Recorder;
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  const log = vi.fn();
  const store = createRecordNoticeStore();
  const deps = {
    state,
    docs: () => docs,
    entityName: (id: string) => (id === 'e1' ? 'Cube' : null),
    log,
    setTimer: (fn: () => void, ms: number) => {
      timers.push({ fn, ms, live: true });
      return timers.length - 1;
    },
    clearTimer: (h: unknown) => void (timers[h as number]!.live = false),
  };
  const off = watchRecordKeys(store, rec, deps);
  const key = (
    entity: string,
    path: string[],
    tick: number,
    easeRemoved: 'in' | 'out' | null = null,
    origin: 'record' | 'click' = 'record',
    action: 'add' | 'remove' = 'add',
  ) => {
    publishRecordStep(rec, {
      origin,
      step: { file: 'intro' } as unknown as RecordStep,
      entity,
      field: path.join('.'),
      tick,
      action,
      easeRemoved,
    });
  };
  return { docs, state, rec, store, timers, log, off, key };
}

describe('record notice', () => {
  it('a new key shows "Keyed <entity> <field> at f<frame>", writes the Console line, restarts the timer', () => {
    const f = fixture();
    f.key('e1', ['transform', 't'], 800 * 3);
    expect(f.store.notice?.text).toBe('Keyed Cube transform.t at f6');
    expect(f.store.notice?.file).toBe('intro');
    expect(f.log).toHaveBeenCalledWith('Keyed Cube transform.t at f6');
    expect(f.timers[0]).toMatchObject({ ms: RECORD_NOTICE_MS, live: true });
    f.key('e9', ['x'], 400);
    expect(f.store.notice?.text).toBe('Keyed e9 x at f1');
    expect(f.timers[0]!.live).toBe(false); // the first timer was replaced
    // a recorder change without a new step does not notify again
    for (const cb of [...f.rec.listeners]) cb();
    expect(f.log).toHaveBeenCalledTimes(2);
  });

  it('goes after the timeout, and when Record turns off', () => {
    const f = fixture();
    f.key('e1', ['a'], 0);
    f.timers[0]!.fn();
    expect(f.store.notice).toBeNull();
    f.key('e1', ['a'], 0);
    f.state.on = false;
    for (const cb of [...f.state.listeners]) cb();
    expect(f.store.notice).toBeNull();
  });

  it('says when the U7 extension removed a clip ease (0031 amendment)', () => {
    const f = fixture();
    f.key('e1', ['transform', 't'], 400, 'in');
    expect(f.store.notice?.text).toBe('Keyed Cube transform.t at f1, ease in removed');
    f.key('e1', ['transform', 't'], 400, 'out');
    expect(f.store.notice?.text).toBe('Keyed Cube transform.t at f1, ease out removed');
  });

  it('a notice without a record step cannot undo: disabled with a reason, it stays up', () => {
    const f = fixture();
    // another timeline step exists: it is NOT undone by the notice (review state M1)
    const before = timelineDoc(f.docs, 'intro')!;
    editTimelineDoc(
      f.docs,
      'intro',
      [{ op: 'set', path: ['duration'], value: before.duration * 2 }] as never,
      'Other edit',
    );
    f.key('e1', ['a'], 0);
    delete (f.store.notice as { step?: unknown }).step; // a notice without a step
    expect(recordNoticeUndoProblem(f.store.notice, f.docs)).toMatch(/nothing to undo/);
    expect(undoRecordNotice(f.store, f.docs, { clearTimer: () => {} })).toBe(false);
    expect(timelineDoc(f.docs, 'intro')!.duration).toBe(before.duration * 2);
    expect(f.store.notice).not.toBeNull();
    dismissRecordNotice(f.store);
    expect(undoRecordNotice(f.store, f.docs)).toBe(false);
  });

  it('a click step (0032 D11): names the row and the timeline; removal says "Removed key"', () => {
    const f = fixture();
    f.key('e1', ['Position'], 800 * 3, null, 'click');
    expect(f.store.notice).toMatchObject({
      text: 'Keyed Cube Position at f6 in intro',
      origin: 'click',
    });
    expect(f.log).toHaveBeenLastCalledWith('Keyed Cube Position at f6 in intro');
    f.key('e1', ['Position'], 400, null, 'click', 'remove');
    expect(f.store.notice?.text).toBe('Removed key Cube Position at f1 in intro');
    f.key('e1', ['Position'], 400, 'out', 'click');
    expect(f.store.notice?.text).toBe('Keyed Cube Position at f1 in intro, ease out removed');
  });

  it('Record turning off keeps a click notice (only a record notice goes)', () => {
    const f = fixture();
    f.key('e1', ['Position'], 0, null, 'click');
    f.state.on = false;
    for (const cb of [...f.state.listeners]) cb();
    expect(f.store.notice?.origin).toBe('click');
    f.state.on = true;
    f.key('e1', ['a'], 0);
    f.state.on = false;
    for (const cb of [...f.state.listeners]) cb();
    expect(f.store.notice).toBeNull();
  });
});
