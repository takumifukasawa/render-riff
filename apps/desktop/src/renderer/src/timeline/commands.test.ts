import { describe, expect, it, vi } from 'vitest';
import { createTimelineAsset } from '@render-riff/timeline';
import type { ApiTimelineState } from '../../../shared/api/methods-timeline';
import { listCommandInfos, runCommandFromApi } from '../api/commands-api';
import type { TimelineTransport } from '../api/timeline-transport';
import { parseChord } from '../commands/chord';
import { KEYMAP, keymapFor } from '../commands/keymap';
import {
  createCommandRegistry,
  execCommand,
  registerCommand,
  registerCommands,
} from '../commands/registry';
import { dispatchKey } from '../commands/window-commands';
import {
  getTimelinePanel,
  inTimelinePanel,
  registerTimelinePanel,
  timelineFocused,
  timelinePanelProps,
  type TimelinePanelHandle,
} from './commands-panel';
import { timelineEditCommands } from './commands';
import { applyTimelineSnapshot, createTimelineDocs, editTimelineDoc, timelineDoc } from './docs';

const state = (o: Partial<ApiTimelineState> = {}): ApiTimelineState => ({
  director: { entity: 'e', component: 'c', timeline: 'intro' },
  tick: 0,
  frame: 10.2,
  seconds: 0,
  playing: false,
  previewing: false,
  seq: 1,
  ...o,
});

function fixture(opts: { focused?: boolean; panel?: Partial<TimelinePanelHandle> | null } = {}) {
  const docs = createTimelineDocs({
    save: () => new Promise(() => {}),
    log: () => {},
    setTimer: () => 0,
    clearTimer: () => {},
  });
  applyTimelineSnapshot(docs, {
    seq: 1,
    timelines: [
      { name: 'intro', status: 'ok', timeline: createTimelineAsset(48_000), rev: 1 },
      { name: 'outro', status: 'ok', timeline: createTimelineAsset(24_000), rev: 2 },
    ],
  });
  const calls: [string, unknown][] = [];
  let st = state();
  const transport: TimelineTransport = {
    state: (d) => {
      calls.push(['state', d]);
      return Promise.resolve(st);
    },
    transport: (playing, d) => {
      calls.push(['transport', { playing, d }]);
      st = { ...st, playing };
      return Promise.resolve();
    },
    setPreview: () => Promise.resolve(),
    seek: (to) => {
      calls.push(['seek', to]);
      return Promise.resolve(st);
    },
  };
  const panelCalls: string[] = [];
  const panel =
    opts.panel === null
      ? null
      : ({
          timeline: () => 'intro',
          addKey: () => panelCalls.push('addKey'),
          deleteSelection: () => panelCalls.push('deleteSelection'),
          frameAll: () => panelCalls.push('frameAll'),
          ...opts.panel,
        } as TimelinePanelHandle);
  const focus = { on: opts.focused ?? true };
  const reg = createCommandRegistry();
  registerCommands(
    reg,
    timelineEditCommands({
      docs: () => docs,
      transport: () => transport,
      panel: () => panel,
      focused: () => focus.on,
    }),
  );
  return { reg, docs, calls, panelCalls, focus, setState: (s: ApiTimelineState) => (st = s) };
}

const setDuration = (d: number) => [{ op: 'set' as const, path: ['duration'], value: d }];
const run = (reg: ReturnType<typeof createCommandRegistry>, id: string, args?: unknown) =>
  runCommandFromApi(reg, { id, args });

describe('timeline edit commands (TB5)', () => {
  it('are the ids, listed for the palette / commands.list', () => {
    const { reg } = fixture();
    expect(
      listCommandInfos(reg, 'editor')
        .map((i) => i.id)
        .sort(),
    ).toEqual(
      [
        'undo',
        'redo',
        'addKey',
        'deleteSelection',
        'stepFrame',
        'goToStart',
        'goToEnd',
        'frameAll',
        'playPause',
        'goToKey', // CE6
        'toggleCurves',
        'frameSelection',
        'frameAllCurves',
        'tangentMenu', // CE5c
        'splitClip', // CL2
        'addClip',
        'duplicateClip',
        'copyClip',
        'pasteClip',
        'trimClipStart',
        'trimClipEnd',
        'setClipSpeed', // LS3
        'setClipLoop',
        'createEasing', // EE3
        'renameEasing',
        'deleteEasing',
        'addEasingKey',
        'deleteEasingKey',
        'setEasingKey',
        'assignEasing',
        'addTrack', // AT4
        'addTrackToRow',
        'addEventTrack', // CA7
        'addMarker',
        'editMarker',
        'copyMarkers',
        'pasteMarkers',
        'copyKeys', // KC2
        'pasteKeys',
        'duplicateKeys',
        'setTempo', // CA6
        'tempoAtPlayhead',
        'setTimeUnit',
        'setAudio', // CA5
        'setAudioOffset',
        'setAudioVolume',
        'toggleMute',
      ]
        .map((n) => `timeline.${n}`)
        .sort(),
    );
  });

  it('every keymap row of timeline.* names one of them', () => {
    const { reg } = fixture();
    for (const e of KEYMAP.filter((k) => k.command.startsWith('timeline.')))
      expect(reg.commands.has(e.command), e.command).toBe(true);
  });

  it('undo / redo act on the file of the panel, then of `name`, and never touch other files', async () => {
    const f = fixture();
    editTimelineDoc(f.docs, 'intro', setDuration(60_000));
    editTimelineDoc(f.docs, 'outro', setDuration(30_000));
    expect(await run(f.reg, 'timeline.undo')).toMatchObject({
      result: { done: true, name: 'intro' },
    });
    expect(timelineDoc(f.docs, 'intro')!.duration).toBe(48_000);
    expect(timelineDoc(f.docs, 'outro')!.duration).toBe(30_000);
    expect(await run(f.reg, 'timeline.redo')).toMatchObject({
      result: { done: true, name: 'intro' },
    });
    expect(timelineDoc(f.docs, 'intro')!.duration).toBe(60_000);
    await run(f.reg, 'timeline.undo', { name: 'outro' });
    expect(timelineDoc(f.docs, 'outro')!.duration).toBe(24_000);
  });

  it('without a panel, undo takes the only file with history; several: disabled', async () => {
    const f = fixture({ panel: null });
    editTimelineDoc(f.docs, 'intro', setDuration(60_000));
    expect(await run(f.reg, 'timeline.undo')).toMatchObject({
      result: { done: true, name: 'intro' },
    });
    editTimelineDoc(f.docs, 'intro', setDuration(61_000));
    editTimelineDoc(f.docs, 'outro', setDuration(30_000));
    await expect(run(f.reg, 'timeline.undo')).rejects.toMatchObject({
      apiError: { code: 'disabled' },
    });
  });

  it('nothing to undo: disabled with the reason (the key is then left alone)', async () => {
    const f = fixture();
    await expect(run(f.reg, 'timeline.undo')).rejects.toMatchObject({
      apiError: { code: 'disabled' },
    });
    expect(execCommand(f.reg, 'timeline.undo')).toBe(false);
  });

  it('keys / palette need the panel focus; the API does not', async () => {
    const f = fixture({ focused: false });
    editTimelineDoc(f.docs, 'intro', setDuration(60_000));
    for (const id of [
      'undo',
      'addKey',
      'deleteSelection',
      'frameAll',
      'stepFrame',
      'goToStart',
      'goToEnd',
      'playPause',
    ])
      expect(execCommand(f.reg, `timeline.${id}`), id).toBe(false);
    expect(f.panelCalls).toEqual([]);
    await run(f.reg, 'timeline.addKey');
    expect(f.panelCalls).toEqual(['addKey']);
    f.focus.on = true;
    expect(execCommand(f.reg, 'timeline.frameAll')).toBe(true);
    expect(f.panelCalls).toEqual(['addKey', 'frameAll']);
  });

  it('AT4: addTrack / addTrackToRow open the panel pickers; no default key', async () => {
    const calls: string[] = [];
    const f = fixture({
      panel: { addTrack: () => calls.push('addTrack'), addTrackToRow: () => calls.push('row') },
    });
    await run(f.reg, 'timeline.addTrack');
    expect(execCommand(f.reg, 'timeline.addTrackToRow')).toBe(true);
    expect(calls).toEqual(['addTrack', 'row']);
    expect(KEYMAP.filter((k) => k.command.startsWith('timeline.addTrack'))).toEqual([]);
    const bare = fixture();
    await expect(run(bare.reg, 'timeline.addTrack')).rejects.toMatchObject({
      apiError: { code: 'disabled' },
    });
    const none = fixture({ panel: null });
    await expect(run(none.reg, 'timeline.addTrackToRow')).rejects.toMatchObject({
      apiError: { code: 'disabled' },
    });
  });

  it('addKey / deleteSelection / frameAll report "no Timeline panel" without one', async () => {
    const f = fixture({ panel: null });
    for (const id of ['addKey', 'deleteSelection', 'frameAll'])
      await expect(run(f.reg, `timeline.${id}`)).rejects.toMatchObject({
        apiError: {
          code: 'disabled',
          message: expect.stringContaining('no Timeline panel') as string,
        },
      });
  });

  it('stepFrame moves by whole frames from the playhead (default +1, never below 0)', async () => {
    const f = fixture();
    await run(f.reg, 'timeline.stepFrame', { delta: -1 });
    expect(f.calls.at(-1)).toEqual(['seek', { frame: 9 }]);
    await run(f.reg, 'timeline.stepFrame');
    expect(f.calls.at(-1)).toEqual(['seek', { frame: 11 }]);
    f.setState(state({ frame: 0.4 }));
    await run(f.reg, 'timeline.stepFrame', { delta: -5 });
    expect(f.calls.at(-1)).toEqual(['seek', { frame: 0 }]);
    await expect(run(f.reg, 'timeline.stepFrame', { delta: 0 })).rejects.toMatchObject({
      apiError: { code: 'invalid' },
    });
  });

  it("goToStart / goToEnd seek to 0 / the director timeline's duration; the panel's director is used", async () => {
    const dir = { entity: 'e', component: 'c' };
    const f = fixture({ panel: { director: () => dir } });
    await run(f.reg, 'timeline.goToStart');
    expect(f.calls.at(-1)).toEqual(['seek', { tick: 0, director: dir }]);
    await run(f.reg, 'timeline.goToEnd');
    expect(f.calls.at(-1)).toEqual(['seek', { tick: 48_000, director: dir }]);
    f.setState(state({ director: null }));
    await expect(run(f.reg, 'timeline.goToEnd')).rejects.toMatchObject({
      apiError: { code: 'disabled' },
    });
  });

  it('playPause plays a paused clock and pauses a running one', async () => {
    const f = fixture();
    await run(f.reg, 'timeline.playPause');
    expect(f.calls.find((c) => c[0] === 'transport')![1]).toMatchObject({ playing: true });
    f.setState(state({ playing: true }));
    await run(f.reg, 'timeline.playPause');
    expect(f.calls.filter((c) => c[0] === 'transport').at(-1)![1]).toMatchObject({
      playing: false,
    });
  });
});

describe('transport follows the panel (TB7d)', () => {
  const ids = [
    'timeline.stepFrame',
    'timeline.goToStart',
    'timeline.goToEnd',
    'timeline.playPause',
  ];
  function withPanelTransport(opts: { director?: boolean } = {}) {
    const log: string[] = [];
    const transport = {
      step: (d: number) => log.push(`step ${d}`),
      goToStart: () => log.push('start'),
      goToEnd: () => log.push('end'),
      playPause: () => log.push('playPause'),
    };
    const dir = { entity: 'e2', component: 'c2' };
    const f = fixture({ panel: { transport, ...(opts.director ? { director: () => dir } : {}) } });
    return { f, log };
  }

  it('with a panel registered, the keys call the panel transport (not the main director)', async () => {
    // the panel shows an unassigned file (no director) or a director: either way the panel decides
    for (const director of [false, true]) {
      const { f, log } = withPanelTransport({ director });
      await run(f.reg, 'timeline.stepFrame', { delta: -2 });
      await run(f.reg, 'timeline.stepFrame');
      await run(f.reg, 'timeline.goToStart');
      await run(f.reg, 'timeline.goToEnd');
      await run(f.reg, 'timeline.playPause');
      expect(log).toEqual(['step -2', 'step 1', 'start', 'end', 'playPause']);
      expect(f.calls).toEqual([]);
    }
  });

  it('an explicit director arg still goes to that director through the engine transport', async () => {
    const { f, log } = withPanelTransport();
    const dir = { entity: 'x', component: 'y' };
    await run(f.reg, 'timeline.goToStart', { director: dir });
    expect(f.calls.at(-1)).toEqual(['seek', { tick: 0, director: dir }]);
    expect(log).toEqual([]);
  });

  it('with no panel registered, the main director is driven as before', async () => {
    const f = fixture({ panel: null });
    for (const id of ids) await run(f.reg, id);
    const kinds = f.calls.map((c) => c[0]).filter((k) => k !== 'state');
    expect(kinds).toEqual(['seek', 'seek', 'seek', 'transport']);
  });
});

describe('keys: timeline before scene (TB5)', () => {
  const rows = keymapFor('editor').map((entry) => ({ entry, chord: parseChord(entry.key) }));
  const ev = (key: string, m = '') => ({
    key,
    metaKey: m.includes('M'),
    ctrlKey: m.includes('C'),
    shiftKey: m.includes('S'),
    altKey: false,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  });

  function both(timelineOn: boolean) {
    const runs: [string, unknown][] = [];
    const reg = createCommandRegistry();
    const ids = [
      'timeline.undo',
      'timeline.redo',
      'timeline.deleteSelection',
      'timeline.stepFrame',
      'timeline.playPause',
      'timeline.addKey',
      'scene.undo',
      'scene.redo',
      'scene.delete',
    ];
    for (const id of ids)
      registerCommand(reg, {
        id,
        title: id,
        run: (a) => void runs.push([id, a]),
        // G3-5: the vfx.* rows need the VFX panel focused (not here)
        enabled: () =>
          id.startsWith('vfx.') ? false : id.startsWith('timeline.') ? timelineOn : !timelineOn,
      });
    return { reg, runs };
  }

  it('in the panel Cmd+Z / Shift+Z / Delete go to the timeline; elsewhere to the scene', () => {
    for (const on of [true, false]) {
      const { reg } = both(on);
      const p = on ? 'timeline' : 'scene';
      expect(dispatchKey(reg, rows, ev('z', 'M'), 'mac')).toBe(`${p}.undo`);
      expect(dispatchKey(reg, rows, ev('Z', 'MS'), 'mac')).toBe(`${p}.redo`);
      expect(dispatchKey(reg, rows, ev('Delete'), 'mac')).toBe(
        on ? 'timeline.deleteSelection' : 'scene.delete',
      );
      expect(dispatchKey(reg, rows, ev('Backspace'), 'mac')).toBe(
        on ? 'timeline.deleteSelection' : 'scene.delete',
      );
    }
  });

  it('plain keys: Left / Right step with their delta, Space plays, K adds; unfocused: left to the page', () => {
    const on = both(true);
    expect(dispatchKey(on.reg, rows, ev('ArrowLeft'), 'mac')).toBe('timeline.stepFrame');
    expect(dispatchKey(on.reg, rows, ev('ArrowRight'), 'mac')).toBe('timeline.stepFrame');
    expect(on.runs.map((r) => r[1])).toEqual([{ delta: -1 }, { delta: 1 }]);
    expect(dispatchKey(on.reg, rows, ev(' '), 'mac')).toBe('timeline.playPause');
    expect(dispatchKey(on.reg, rows, ev('k'), 'mac')).toBe('timeline.addKey');
    const off = both(false);
    for (const k of ['ArrowLeft', ' ', 'k'])
      expect(dispatchKey(off.reg, rows, ev(k), 'mac')).toBeNull();
  });
});

describe('panel focus and the hook (TB5)', () => {
  const el = (inside: boolean, tag = 'DIV') =>
    ({
      tagName: tag,
      isContentEditable: false,
      closest: (sel: string) =>
        sel.includes('timeline-panel') ? (inside ? {} : null) : sel === '.cm-editor' ? null : null,
    }) as unknown as Element;

  it('the panel root props mark it; focus inside enables, a text field inside does not', () => {
    expect(timelinePanelProps()).toEqual({ 'data-timeline-panel': '' });
    expect(inTimelinePanel(el(true))).toBe(true);
    expect(timelineFocused(el(true))).toBe(true);
    expect(timelineFocused(el(false))).toBe(false);
    expect(timelineFocused(null)).toBe(false);
    expect(timelineFocused(el(true, 'TEXTAREA'))).toBe(false);
  });

  it('registerTimelinePanel: one handle at a time; only its own unregister clears it', () => {
    const a = { timeline: () => 'a', addKey: () => 1, deleteSelection: () => 1, frameAll: () => 1 };
    const b = { ...a, timeline: () => 'b' };
    const offA = registerTimelinePanel(a);
    const offB = registerTimelinePanel(b);
    offA();
    expect(getTimelinePanel()).toBe(b);
    offB();
    expect(getTimelinePanel()).toBeNull();
  });
});

describe('timeline.toggleRecord (TBR4, decision 0031 D17)', () => {
  const rec = (unavailable: string | null) => {
    let on = false;
    const toggle = vi.fn((want: boolean | undefined) => {
      const next = want ?? !on;
      if (next && unavailable) return { on, file: null, refusal: unavailable };
      on = next;
      return { on, file: on ? 'intro' : null, refusal: null };
    });
    const reg = createCommandRegistry();
    registerCommands(
      reg,
      timelineEditCommands({
        docs: () => null,
        transport: () => ({}) as TimelineTransport,
        panel: () => null,
        focused: () => false,
        record: { toggle, unavailable: () => (on ? null : unavailable), isOn: () => on },
      }),
    );
    return { reg, toggle };
  };

  it('runs without panel focus: flips, or sets {on}; the answer is the state', async () => {
    const { reg, toggle } = rec(null);
    expect(await run(reg, 'timeline.toggleRecord')).toMatchObject({
      result: { on: true, file: 'intro' },
    });
    expect(await run(reg, 'timeline.toggleRecord', { on: true })).toMatchObject({
      result: { on: true },
    });
    expect(await run(reg, 'timeline.toggleRecord', { on: false })).toMatchObject({
      result: { on: false, file: null },
    });
    expect(toggle).toHaveBeenCalledTimes(3);
  });

  it('lists `checked` (D14): the Record state for toggleRecord, null for other commands', async () => {
    const { reg } = rec(null);
    const checked = (id: string) =>
      listCommandInfos(reg, 'editor').find((i) => i.id === id)!.checked;
    expect(checked('timeline.toggleRecord')).toBe(false);
    await run(reg, 'timeline.toggleRecord');
    expect(checked('timeline.toggleRecord')).toBe(true);
    expect(checked('timeline.undo')).toBeNull();
  });

  it('is listed with its enabled state and the reason; has no default key (D17)', async () => {
    const { reg } = rec('no timeline is shown in the Timeline panel');
    const info = listCommandInfos(reg, 'editor').find((i) => i.id === 'timeline.toggleRecord')!;
    expect(info).toMatchObject({ enabled: false, argsOptional: true });
    expect(info.disabledReason).toMatch(/shown in the Timeline panel/);
    // turning off is always allowed
    expect(await run(reg, 'timeline.toggleRecord', { on: false })).toMatchObject({
      result: { on: false },
    });
    expect(KEYMAP.some((k) => k.command === 'timeline.toggleRecord')).toBe(false);
  });

  it('a turn-on with nothing to record into is a `disabled` error', async () => {
    const { reg } = rec('no director plays this timeline: assign it to a director first');
    await expect(run(reg, 'timeline.toggleRecord', { on: true })).rejects.toMatchObject({
      apiError: { code: 'disabled' },
    });
  });
});
