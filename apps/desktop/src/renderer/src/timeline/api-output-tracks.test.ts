import { describe, expect, it } from 'vitest';
import { createTimelineAsset, type DocOp, type TimelineAsset } from '@render-riff/timeline';
import { API_REFUSED_OUTPUT } from '../../../shared/api/methods-commands';
import { runCommandFromApi } from '../api/commands-api';
import { createApiHandlerRegistry, dispatchApiCall } from 'app-mcp-bridge/window';
import { registerEditorTimelineHandlers } from '../api/editor/timeline';
import { createCommandRegistry, registerCommand, registerCommands } from '../commands/registry';
import { timelineEditCommands } from './commands';
import type { TimelinePanelHandle } from './commands-panel';
import {
  applyTimelineSnapshot,
  createTimelineDocs,
  editTimelineDoc,
  redoTimelineDoc,
  timelineDoc,
  undoTimelineDoc,
} from './docs';
import { docsEditTarget } from './edit-target';

/** S1c (0021 G): the API does not change a timeline's tracks on the live-output params. */

const mode = (tick: number, value: string) => ({ tick, value, interpolation: 'constant' });
const num = (tick: number, value: number) => ({ tick, value, interpolation: 'linear' });
const paramTrack = (id: string, param: string, keys: unknown[]) => ({
  id,
  kind: 'param',
  param,
  clips: [{ id: `${id}-c`, start: 0, duration: 8000, curves: [{ keys }] }],
});
const PANIC = paramTrack('p', 'panic.mode', [mode(0, 'off'), mode(4000, 'blackout')]);
const EASE = {
  keys: [
    { x: 0, y: 0, interpolation: 'linear' },
    { x: 1, y: 1, interpolation: 'linear' },
  ],
};

const asset = (panic: boolean): TimelineAsset =>
  ({
    ...createTimelineAsset(240_000),
    easings: { used: EASE, free: EASE },
    tracks: [
      paramTrack('b', 'bloom.intensity', [num(0, 0), num(4000, 1)]),
      ...(panic
        ? [
            {
              ...PANIC,
              clips: [{ ...PANIC.clips[0]!, easeIn: { ticks: 100, ease: 'custom:used' } }],
            },
          ]
        : []),
    ],
  }) as unknown as TimelineAsset;

function fixture(panic = true) {
  const logs: string[] = [];
  const docs = createTimelineDocs({
    save: () => new Promise(() => {}),
    log: (_l, m) => void logs.push(m),
    setTimer: () => 0,
    clearTimer: () => {},
    canonicalParam: (id) => (id === 'x.black' ? 'panic.mode' : id),
  });
  applyTimelineSnapshot(docs, {
    seq: 1,
    timelines: [{ name: 'main', status: 'ok', timeline: asset(panic), rev: 1 }],
  });
  const api = createApiHandlerRegistry('editor');
  registerEditorTimelineHandlers(api, () => docs, {
    seq: () => 1,
    create: () => Promise.reject(new Error('no')),
  });
  const target = docsEditTarget(docs, 'main');
  const reg = createCommandRegistry();
  registerCommands(
    reg,
    timelineEditCommands({
      docs: () => docs,
      transport: () => ({}) as never,
      panel: () =>
        ({
          timeline: () => 'main',
          deleteSelection: () => target.apply([{ op: 'remove', path: ['tracks', 'p'] }], 'Delete'),
        }) as unknown as TimelinePanelHandle,
      focused: () => true,
    }),
  );
  const apply = async (ops: unknown[]) => {
    const r = (await dispatchApiCall(api, {
      id: 1,
      method: 'timeline.apply',
      params: { name: 'main', ops },
    })) as { ok: boolean; error?: { code: string; data?: { reason?: string } } };
    return r.ok ? 'ok' : r.error!.code === 'disabled' ? r.error!.data?.reason : r.error!.code;
  };
  const run = (id: string, args?: unknown) =>
    runCommandFromApi(reg, { id, args }).then(
      () => 'ok',
      (e: { apiError?: { code: string; data?: { reason?: string } } }) =>
        e.apiError?.code === 'disabled' ? e.apiError.data?.reason : (e.apiError?.code ?? String(e)),
    );
  const human = (ops: DocOp[]) => editTimelineDoc(docs, 'main', ops, 'human').ok;
  return { docs, reg, logs, apply, run, human, doc: () => timelineDoc(docs, 'main')! };
}

const setKey = (track: string, value: unknown): DocOp => ({
  op: 'set',
  path: ['tracks', track, 'clips', `${track}-c`, 'curves', 0, 'keys', 0, 'value'],
  value,
});

describe('timeline.apply and the live-output params (S1c)', () => {
  it.each(['panic.mode', 'play.standalone', 'x.black'])(
    'refuses to add a track on %s; nothing of the call applies',
    async (param) => {
      const f = fixture(false);
      const before = f.doc();
      expect(
        await f.apply([
          { op: 'set', path: ['duration'], value: 200_000 },
          { op: 'insert', path: ['tracks'], value: paramTrack('n', param, [mode(0, 'blackout')]) },
        ]),
      ).toBe(API_REFUSED_OUTPUT);
      expect(f.doc()).toBe(before);
      expect(f.logs).toHaveLength(1);
    },
  );

  it.each<[string, unknown[]]>([
    ['a key', [setKey('p', 'blackout')]],
    ['a clip', [{ op: 'set', path: ['tracks', 'p', 'clips', 'p-c', 'start'], value: 10 }]],
    ['its param', [{ op: 'set', path: ['tracks', 'p', 'param'], value: 'bloom.radius' }]],
    ['liveOverride', [{ op: 'set', path: ['tracks', 'p', 'liveOverride'], value: true }]],
    ['the track away', [{ op: 'remove', path: ['tracks', 'p'] }]],
    ['another track onto it', [{ op: 'set', path: ['tracks', 'b', 'param'], value: 'panic.mode' }]],
    ['the list of tracks', [{ op: 'set', path: ['tracks'], value: [] }]],
    [
      'the custom easing it uses',
      [{ op: 'set', path: ['easings', 'used', 'keys', 0, 'interpolation'], value: 'constant' }],
    ],
  ])('refuses to change %s', async (_what, ops) => {
    const f = fixture();
    const before = f.doc();
    expect(await f.apply(ops)).toBe(API_REFUSED_OUTPUT);
    expect(f.doc()).toBe(before);
  });

  it('ops that leave the track as it was pass (by the result, not by the op)', async () => {
    const f = fixture();
    expect(await f.apply([setKey('b', 0.5)])).toBe('ok');
    expect(await f.apply([{ op: 'remove', path: ['easings', 'free'] }])).toBe('ok');
    expect(await f.apply([setKey('p', 'blackout'), setKey('p', 'off'), setKey('b', 0.7)])).toBe(
      'ok',
    );
    expect(await f.apply([{ op: 'remove', path: ['tracks', 'b'] }])).toBe('ok');
    expect(f.doc().tracks.map((t) => t.id)).toEqual(['p']);
  });
});

describe('API commands and the live-output params (S1c)', () => {
  it('a command edit of the track is refused; the same edit of another track runs', async () => {
    const f = fixture();
    const before = f.doc();
    const speed = (track: string) => ({ name: 'main', track, clip: `${track}-c`, speed: 2 });
    expect(await f.run('timeline.setClipSpeed', speed('p'))).toBe(API_REFUSED_OUTPUT);
    expect(await f.run('timeline.deleteSelection')).toBe(API_REFUSED_OUTPUT);
    expect(f.doc()).toBe(before);
    expect(await f.run('timeline.setClipSpeed', speed('b'))).toBe('ok');
    expect(f.doc()).not.toBe(before);
  });

  it('undo / redo: refused when the step changes the track; the step stays', async () => {
    const f = fixture();
    expect(f.human([setKey('p', 'blackout')])).toBe(true);
    const edited = f.doc();
    expect(await f.run('timeline.undo')).toBe(API_REFUSED_OUTPUT);
    expect(f.doc()).toBe(edited);
    expect(undoTimelineDoc(f.docs, 'main')).not.toBeNull(); // the human's undo
    const undone = f.doc();
    expect(await f.run('timeline.redo')).toBe(API_REFUSED_OUTPUT);
    expect(f.doc()).toBe(undone);
    expect(redoTimelineDoc(f.docs, 'main')).not.toBeNull();
    expect(await f.apply([setKey('b', 0.5)])).toBe('ok');
    expect(await f.run('timeline.undo')).toBe('ok');
    expect(await f.run('timeline.redo')).toBe('ok');
  });

  it('a human is not restricted, also while an API command waits', async () => {
    const f = fixture();
    let finish = () => {};
    registerCommand(f.reg, {
      id: 'test.wait',
      title: 'Wait',
      run: () => new Promise<void>((r) => (finish = r)),
    });
    const waiting = f.run('test.wait');
    expect(f.human([setKey('p', 'blackout')])).toBe(true);
    finish();
    expect(await waiting).toBe('ok');
    expect(f.human([{ op: 'remove', path: ['tracks', 'p'] }])).toBe(true);
  });
});
