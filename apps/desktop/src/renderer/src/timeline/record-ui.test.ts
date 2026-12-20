import { describe, expect, it } from 'vitest';
import { createRecordState, recordStatus, setRecord, type RecordEnv } from './record-state';
import { recordUiOf, recordUnavailable, toggleRecord } from './record-ui';

/** TBR4 (decision 0031 D9 / D17): the toolbar's view of Record and the toggle. */

const DIR = { entity: 'dir', component: 'c' };

function env(o: { playing?: boolean; linked?: boolean; shown?: boolean; director?: boolean } = {}) {
  let preview = false;
  const e: RecordEnv = {
    shown: () =>
      o.shown === false ? null : { file: 'intro', director: o.director === false ? null : DIR },
    directorView: () => ({
      director: { playing: o.playing ?? false, tick: 0 } as never,
      previewing: true,
      at: 0,
    }),
    linked: () => o.linked ?? true,
    playing: () => false,
    now: () => 0,
    setPreview: (on) => void (preview = on),
  };
  return { e, preview: () => preview };
}

describe('toggleRecord', () => {
  it('turns on and off, flipping without an argument; on turns Edit Preview on', () => {
    const s = createRecordState();
    const { e, preview } = env();
    expect(toggleRecord(undefined, s, e)).toEqual({ on: true, file: 'intro', refusal: null });
    expect(preview()).toBe(true);
    expect(toggleRecord(undefined, s, e)).toEqual({ on: false, file: null, refusal: null });
    expect(toggleRecord(false, s, e).on).toBe(false);
  });

  it('says why it cannot turn on and stays off', () => {
    const s = createRecordState();
    expect(toggleRecord(true, s, env({ shown: false }).e).refusal).toMatch(/no timeline is shown/);
    expect(toggleRecord(true, s, env({ director: false }).e).refusal).toMatch(/no director/);
    expect(toggleRecord(true, s, null).refusal).toMatch(/not ready/);
    expect(s.on).toBe(false);
  });
});

describe('recordUnavailable', () => {
  it('names the reason while off and nothing while on', () => {
    const s = createRecordState();
    expect(recordUnavailable(s, env({ shown: false }).e)).toMatch(/no timeline/);
    expect(recordUnavailable(s, env().e)).toBeNull();
    setRecord(s, env().e, true);
    expect(recordUnavailable(s, env({ shown: false }).e)).toBeNull();
  });
});

describe('recordUiOf', () => {
  it('off / active / suspended with the reason as the note', () => {
    const s = createRecordState();
    expect(recordUiOf(recordStatus(s, env().e))).toMatchObject({ mode: 'off', note: null });
    setRecord(s, env().e, true);
    expect(recordUiOf(recordStatus(s, env().e))).toMatchObject({
      on: true,
      active: true,
      mode: 'active',
      note: null,
      file: 'intro',
    });
    const playing = recordUiOf(recordStatus(s, env({ playing: true }).e));
    expect(playing).toMatchObject({ on: true, active: false, mode: 'suspended' });
    expect(playing.note).toMatch(/^Record suspended: the timeline is playing/);
    expect(recordUiOf(recordStatus(s, env({ linked: false }).e)).note).toMatch(/no link/);
  });

  it('says why Record went off by itself, and nothing after a plain toggle off', () => {
    const s = createRecordState();
    const { e } = env();
    setRecord(s, e, true);
    s.on = false;
    s.offReason = 'the Timeline panel was closed';
    expect(recordUiOf(recordStatus(s, e)).note).toBe('Record off: the Timeline panel was closed');
    s.offReason = null;
    expect(recordUiOf(recordStatus(s, e)).note).toBeNull();
  });
});
