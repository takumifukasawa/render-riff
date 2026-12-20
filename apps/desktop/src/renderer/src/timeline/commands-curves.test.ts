import { describe, expect, it } from 'vitest';
import { TIMELINE_DIRECTOR_COMPONENT, defaultTimelineDirectorData } from '@render-riff/scene';
import { createTimelineAsset, type TimelineAsset } from '@render-riff/timeline';
import { listCommandInfos, runCommandFromApi } from '../api/commands-api';
import { parseChord } from '../commands/chord';
import { KEYMAP, keymapFor } from '../commands/keymap';
import { createCommandRegistry, execCommand, registerCommands } from '../commands/registry';
import { dispatchKey } from '../commands/window-commands';
import { createEditorScene } from '../scene/scene-store';
import { entityOfPreset } from '../scene/scene-tree';
import { timelineEditCommands } from './commands';
import type { TimelinePanelHandle } from './commands-panel';
import { applyTimelineSnapshot, createTimelineDocs, timelineDoc, timelineDocFile } from './docs';
import type { KeyRef } from './gesture-refs';
import { curveKeyRefs, interpolationOps } from './tangent-commands';

/** CE6 (decision 0033 D13): the curve-edit commands through commands.run, view commands, keymap. */

const TR = 24_000;
const CURVE = 'transform.t:0';
const REF = (tick: number): KeyRef => ({ trackId: 't', clipId: 'c', curve: CURVE, tick });

const baseAsset = (): TimelineAsset => ({
  ...createTimelineAsset(TR * 10),
  tracks: [
    {
      id: 't',
      kind: 'property',
      binding: 'Cam',
      clips: [
        {
          id: 'c',
          start: 0,
          duration: TR * 10,
          curves: [
            {
              property: 'transform.t',
              channel: 0,
              keys: [
                { tick: 0, value: 0, interpolation: 'cubic' },
                { tick: 24_000, value: 10, interpolation: 'cubic' },
                { tick: 48_000, value: 0, interpolation: 'cubic' },
              ],
            },
            {
              property: 'transform.t',
              channel: 1,
              keys: [{ tick: 0, value: 'x', interpolation: 'constant' }] as never,
            },
          ],
        },
      ],
    },
  ],
});

function fixture(opts: { panel?: Partial<TimelinePanelHandle> | null; focused?: boolean } = {}) {
  const dir = entityOfPreset('empty', 'dir', 'Director', null);
  dir.components = [
    ...dir.components,
    {
      id: 'c-dir',
      type: TIMELINE_DIRECTOR_COMPONENT,
      data: { ...defaultTimelineDirectorData(), timeline: 'main' },
    },
  ];
  const store = createEditorScene('main', { version: 7, entities: [dir] });
  const docs = createTimelineDocs({
    save: () => new Promise(() => {}),
    log: () => {},
    setTimer: () => 0,
    clearTimer: () => {},
  });
  applyTimelineSnapshot(docs, {
    seq: 1,
    timelines: [
      { name: 'main', status: 'ok', timeline: baseAsset(), rev: 1 },
      { name: 'other', status: 'ok', timeline: baseAsset(), rev: 2 },
    ],
  });
  const calls: [string, unknown?][] = [];
  const panel =
    opts.panel === null
      ? null
      : ({
          timeline: () => 'main',
          addKey: () => 0,
          deleteSelection: () => 0,
          frameAll: () => calls.push(['frameAll']),
          ...opts.panel,
        } as TimelinePanelHandle);
  const focus = { on: opts.focused ?? true };
  let seq = 7;
  const reg = createCommandRegistry();
  registerCommands(
    reg,
    timelineEditCommands({
      docs: () => docs,
      transport: () => ({}) as never,
      panel: () => panel,
      focused: () => focus.on,
      keys: { recorder: () => null, store: () => store, seq: () => ++seq },
    }),
  );
  const run = (id: string, args?: unknown) => runCommandFromApi(reg, { id, args });
  const keys = () =>
    timelineDoc(docs, 'main')!.tracks[0] as never as {
      clips: { curves: { keys: Record<string, unknown>[] }[] }[];
    };
  const k0 = () => keys().clips[0]!.curves[0]!.keys;
  return { reg, docs, run, calls, focus, k0 };
}

const code = (p: Promise<unknown>): Promise<string | null> =>
  p.then(
    () => null,
    (e: { apiError?: { code: string } }) => e.apiError?.code ?? 'other',
  );

const KEY1 = { track: 't', clip: 'c', curve: CURVE, tick: 24_000 };

describe('timeline.setTangentMode / setInterpolation (api)', () => {
  it('setTangentMode: stores the resolved slope, one undo step, answer {seq, file, keys, skipped}', async () => {
    const f = fixture();
    const out = await f.run('timeline.setTangentMode', { mode: 'flat', keys: [KEY1] });
    expect(out).toMatchObject({ result: { seq: 8, file: 'main', keys: 1, skipped: 0 } });
    expect(f.k0()[1]).toMatchObject({ tangentMode: 'user', tangent: 0 });
    expect(timelineDocFile(f.docs, 'main')!.history!.undo).toHaveLength(1);
  });

  it('counts skipped: non-number keys and keys that do not exist', async () => {
    const f = fixture();
    const out = (await f.run('timeline.setTangentMode', {
      mode: 'user',
      keys: [
        KEY1,
        { track: 't', clip: 'c', curve: 'transform.t:1', tick: 0 }, // a string value
        { ...KEY1, tick: 12_345 }, // no such key
        { ...KEY1, track: 'nope' },
      ],
    })) as { result: { keys: number; skipped: number } };
    expect(out.result).toMatchObject({ keys: 1, skipped: 3 });
    expect(f.k0()[1]).toMatchObject({ tangentMode: 'user' });
  });

  it('a name / director picks the file; a bad name or director is invalid; nothing else changes', async () => {
    const f = fixture({ panel: null });
    await f.run('timeline.setTangentMode', { mode: 'flat', keys: [KEY1], name: 'other' });
    expect(timelineDoc(f.docs, 'main')).toEqual(baseAsset());
    expect(
      (timelineDoc(f.docs, 'other')!.tracks[0] as never as { clips: { curves: never[][] }[] })
        .clips[0]!.curves[0],
    ).toBeDefined();
    const viaDirector = await f.run('timeline.setInterpolation', {
      interpolation: 'linear',
      keys: [KEY1],
      director: { entity: 'dir', component: 'c-dir' },
    });
    expect(viaDirector).toMatchObject({ result: { file: 'main', keys: 1 } });
    expect(f.k0()[1]).toMatchObject({ interpolation: 'linear' });
    expect(
      await code(f.run('timeline.setTangentMode', { mode: 'auto', keys: [KEY1], name: 'zzz' })),
    ).toBe('invalid');
    expect(await code(f.run('timeline.setTangentMode', { mode: 'auto', keys: [KEY1] }))).toBe(
      'disabled',
    ); // no panel, no name / director
  });

  it('keys are required from the API; malformed keys / modes are invalid', async () => {
    const f = fixture();
    for (const args of [
      { mode: 'flat' },
      { mode: 'flat', keys: [] },
      { mode: 'flat', keys: [{ track: 't' }] },
      { mode: 'wobbly', keys: [KEY1] },
    ])
      expect(await code(f.run('timeline.setTangentMode', args)), JSON.stringify(args)).toBe(
        'invalid',
      );
    expect(timelineDoc(f.docs, 'main')).toEqual(baseAsset());
  });

  it('setInterpolation: ease needs a name and is removed again; non-number keys keep constant', async () => {
    const f = fixture();
    expect(
      await code(f.run('timeline.setInterpolation', { interpolation: 'ease', keys: [KEY1] })),
    ).toBe('invalid');
    await f.run('timeline.setInterpolation', {
      interpolation: 'ease',
      ease: 'cubicInOut',
      keys: [KEY1],
    });
    expect(f.k0()[1]).toMatchObject({ interpolation: 'ease', ease: 'cubicInOut' });
    await f.run('timeline.setInterpolation', { interpolation: 'constant', keys: [KEY1] });
    expect(f.k0()[1]).toEqual({ tick: 24_000, value: 10, interpolation: 'constant' });
    const r = (await f.run('timeline.setInterpolation', {
      interpolation: 'linear',
      keys: [{ ...KEY1, curve: 'transform.t:1', tick: 0 }],
    })) as { result: { keys: number; skipped: number } };
    expect(r.result).toMatchObject({ keys: 0, skipped: 1 });
  });

  it('a refused edit (busy) changes nothing', async () => {
    const f = fixture();
    const before = f.k0().map((k) => ({ ...k }));
    const r = await f.run('timeline.setTangentMode', { mode: 'break', keys: [KEY1] });
    expect(r).toMatchObject({ result: { keys: 1 } });
    expect(f.k0()[1]).toMatchObject({ tangentMode: 'break' });
    expect(before[1]).not.toHaveProperty('tangentMode');
  });
});

describe('editor source (the panel selection)', () => {
  const sel = [REF(0), REF(24_000)];
  it('acts on selectedKeys; disabled without a selection or focus', () => {
    const f = fixture({ panel: { selectedKeys: () => sel } });
    expect(execCommand(f.reg, 'timeline.setTangentMode', { mode: 'user' })).toBe(true);
    expect(f.k0()[0]).toMatchObject({ tangentMode: 'user' });
    expect(f.k0()[1]).toMatchObject({ tangentMode: 'user' });
    expect(f.k0()[2]).not.toHaveProperty('tangentMode');
    f.focus.on = false;
    expect(execCommand(f.reg, 'timeline.setTangentMode', { mode: 'auto' })).toBe(false);
    const none = fixture({ panel: { selectedKeys: () => [] } });
    expect(execCommand(none.reg, 'timeline.setInterpolation', { interpolation: 'linear' })).toBe(
      false,
    );
  });
});

describe('view commands', () => {
  const viewPanel = (shown: boolean) => {
    const log: string[] = [];
    return {
      log,
      panel: {
        curvesShown: () => shown,
        toggleCurves: () => log.push('toggleCurves'),
        frameSelection: () => log.push('frameSelection'),
        frameAllCurves: () => log.push('frameAllCurves'),
        goToKey: (d: number) => log.push(`goToKey ${d}`),
      } as Partial<TimelinePanelHandle>,
    };
  };

  it('are enabled for the API with a panel registered, disabled without one', () => {
    const w = viewPanel(true);
    const on = fixture({ panel: w.panel, focused: false });
    const info = listCommandInfos(on.reg, 'editor');
    for (const id of ['toggleCurves', 'frameSelection', 'frameAllCurves', 'goToKey'])
      expect(
        info.find((i) => i.id === `timeline.${id}`),
        id,
      ).toMatchObject({ enabled: true });
    const off = fixture({ panel: null, focused: false });
    for (const i of listCommandInfos(off.reg, 'editor').filter((x) =>
      /Curves|frameSelection|goToKey/.test(x.id),
    ))
      expect(i.enabled, i.id).toBe(false);
  });

  it('run through the panel hook; frameSelection / frameAllCurves need the Curves view', async () => {
    const w = viewPanel(true);
    const f = fixture({ panel: w.panel });
    await f.run('timeline.toggleCurves');
    await f.run('timeline.frameSelection');
    await f.run('timeline.frameAllCurves');
    await f.run('timeline.goToKey', { delta: -1 });
    expect(w.log).toEqual(['toggleCurves', 'frameSelection', 'frameAllCurves', 'goToKey -1']);
    expect(await code(f.run('timeline.goToKey', { delta: 0 }))).toBe('invalid');
    const d = viewPanel(false);
    const dope = fixture({ panel: d.panel });
    expect(await code(dope.run('timeline.frameSelection'))).toBe('disabled');
    expect(await dope.run('timeline.toggleCurves')).toMatchObject({ result: expect.anything() });
    expect(d.log).toEqual(['toggleCurves']);
  });

  it('a panel without the Curves view answers disabled', async () => {
    const f = fixture({ panel: { curvesShown: () => true } });
    expect(await code(f.run('timeline.toggleCurves'))).toBe('disabled');
  });
});

describe('keymap', () => {
  const entries = keymapFor('editor').map((entry) => ({ entry, chord: parseChord(entry.key) }));
  const press = (reg: ReturnType<typeof createCommandRegistry>, key: string, mod = false) =>
    dispatchKey(
      reg,
      entries,
      {
        key,
        metaKey: mod,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        preventDefault() {},
        stopPropagation() {},
      } as never,
      'mac',
    );

  it('F: frameSelection first, falling through to frameAll in Dope', () => {
    const rows = KEYMAP.filter((k) => k.key === 'F').map((k) => k.command);
    expect(rows).toEqual(['timeline.frameSelection', 'timeline.frameAll']);
    const w = { shown: false };
    const f = fixture({
      panel: {
        curvesShown: () => w.shown,
        frameSelection: () => f.calls.push(['frameSelection']),
      },
    });
    expect(press(f.reg, 'f')).toBe('timeline.frameAll');
    w.shown = true;
    expect(press(f.reg, 'f')).toBe('timeline.frameSelection');
    expect(f.calls).toEqual([['frameAll'], ['frameSelection']]);
  });

  it('A frames the curves (Curves only), Mod+[ / Mod+] go to the previous / next key', () => {
    const w = { shown: false };
    const log: string[] = [];
    const f = fixture({
      panel: {
        curvesShown: () => w.shown,
        frameAllCurves: () => log.push('all'),
        goToKey: (d) => log.push(`key ${d}`),
      },
    });
    expect(press(f.reg, 'a')).toBeNull();
    w.shown = true;
    expect(press(f.reg, 'a')).toBe('timeline.frameAllCurves');
    expect(press(f.reg, '[', true)).toBe('timeline.goToKey');
    expect(press(f.reg, ']', true)).toBe('timeline.goToKey');
    expect(log).toEqual(['all', 'key -1', 'key 1']);
  });
});

describe('timeline.tangentMenu (CE5c, T)', () => {
  const sel = [REF(0)];
  const open = () => {
    const log: string[] = [];
    return { log, tangentMenu: () => log.push('menu') };
  };

  it('opens the panel menu; enabled only with a panel, the focus and a key selection', async () => {
    const w = open();
    const f = fixture({ panel: { selectedKeys: () => sel, tangentMenu: w.tangentMenu } });
    expect(execCommand(f.reg, 'timeline.tangentMenu')).toBe(true);
    expect(w.log).toEqual(['menu']);
    f.focus.on = false;
    expect(execCommand(f.reg, 'timeline.tangentMenu')).toBe(false);
    const none = fixture({ panel: { selectedKeys: () => [], tangentMenu: w.tangentMenu } });
    expect(execCommand(none.reg, 'timeline.tangentMenu')).toBe(false);
    const noPanel = fixture({ panel: null });
    expect(execCommand(noPanel.reg, 'timeline.tangentMenu')).toBe(false);
    expect(w.log).toEqual(['menu']);
  });

  it('T is bound to it in the Timeline scope', () => {
    const rows = KEYMAP.filter((k) => k.key === 'T');
    expect(rows).toEqual([
      expect.objectContaining({
        command: 'timeline.tangentMenu',
        windows: ['editor'],
        scope: 'timeline',
      }),
    ]);
  });

  it('a panel without the menu answers disabled', async () => {
    const f = fixture({ panel: { selectedKeys: () => sel } });
    expect(await code(f.run('timeline.tangentMenu'))).toBe('disabled');
  });
});

describe('tangent-commands helpers', () => {
  it('curveKeyRefs resolves selection refs to file positions, dropping repeats and gone keys', () => {
    const r = curveKeyRefs(baseAsset(), [REF(0), REF(0), REF(24_000), REF(5)]);
    expect(r).toEqual({
      refs: [
        { trackId: 't', clipId: 'c', curveIndex: 0, keyIndex: 0 },
        { trackId: 't', clipId: 'c', curveIndex: 0, keyIndex: 1 },
      ],
      skipped: 1,
    });
  });

  it('interpolationOps emits nothing for a key already so', () => {
    const a = baseAsset();
    const { refs } = curveKeyRefs(a, [REF(0)]);
    expect(interpolationOps(a, refs, { interpolation: 'cubic' })).toEqual({ ops: [], skipped: 0 });
  });
});
