import { describe, expect, it } from 'vitest';
import { createTimelineAsset, type TimelineAsset } from '@render-riff/timeline';
import { runCommandFromApi } from '../api/commands-api';
import { parseChord } from '../commands/chord';
import { KEYMAP, keymapFor } from '../commands/keymap';
import {
  createCommandRegistry,
  execCommand,
  registerCommand,
  registerCommands,
} from '../commands/registry';
import { dispatchKey } from '../commands/window-commands';
import { pickedRowTrack } from './clip-commands';
import { timelineEditCommands } from './commands';
import type { ClipPanelContext, TimelinePanelHandle } from './commands-panel';
import { applyTimelineSnapshot, createTimelineDocs, timelineDoc, timelineDocFile } from './docs';
import type { ClipRef } from './gesture-refs';

/** CL2 (decision 0035): the clip commands through commands.run and the keymap. */

const TR = 24_000;
const TPF = 400; // 60 fps

const baseAsset = (ease = false): TimelineAsset => ({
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
          duration: TR * 4,
          curves: [
            {
              property: 'transform.t',
              channel: 0,
              keys: [
                {
                  tick: 0,
                  value: 0,
                  ...(ease
                    ? { interpolation: 'ease', ease: 'quadIn' }
                    : { interpolation: 'linear' }),
                } as never,
                { tick: TR * 4, value: 8, interpolation: 'linear' },
              ],
            },
          ],
        },
      ],
    },
  ],
});

function fixture(
  opts: {
    panel?: boolean;
    focused?: boolean;
    selected?: ClipRef[];
    row?: string | null;
    ease?: boolean;
  } = {},
) {
  const docs = createTimelineDocs({
    save: () => new Promise(() => {}),
    log: () => {},
    setTimer: () => 0,
    clearTimer: () => {},
  });
  applyTimelineSnapshot(docs, {
    seq: 1,
    timelines: [{ name: 'main', status: 'ok', timeline: baseAsset(opts.ease), rev: 1 }],
  });
  const state = {
    playhead: 10 * TPF + 123, // between frames: snapped to frame 10
    selected: opts.selected ?? ([] as ClipRef[]),
    row: opts.row ?? null,
    editable: true,
    hints: [] as string[],
    selects: [] as ClipRef[],
  };
  const ctx: ClipPanelContext = {
    selectedClips: () => state.selected,
    trackId: () => state.row,
    playhead: () => state.playhead,
    editable: () => state.editable,
    hint: (m) => state.hints.push(m),
    select: (r) => state.selects.push(r),
  };
  const panel =
    opts.panel === false
      ? null
      : ({
          timeline: () => 'main',
          addKey: () => 0,
          deleteSelection: () => 0,
          frameAll: () => 0,
          clips: ctx,
        } as TimelinePanelHandle);
  const focus = { on: opts.focused ?? true };
  const reg = createCommandRegistry();
  registerCommands(
    reg,
    timelineEditCommands({
      docs: () => docs,
      transport: () => ({}) as never,
      panel: () => panel,
      focused: () => focus.on,
    }),
  );
  const run = (id: string, args?: unknown) => runCommandFromApi(reg, { id, args });
  const clips = () =>
    (
      timelineDoc(docs, 'main')!.tracks[0] as unknown as {
        clips: { id: string; start: number; duration: number }[];
      }
    ).clips;
  const undos = () => timelineDocFile(docs, 'main')!.history!.undo.length;
  return { reg, docs, run, state, focus, clips, undos };
}

const result = async (p: Promise<unknown>) =>
  ((await p) as { result: Record<string, unknown> }).result;
const code = (p: Promise<unknown>): Promise<string | null> =>
  p.then(
    () => null,
    (e: { apiError?: { code: string } }) => e.apiError?.code ?? 'other',
  );

describe('clip commands (editor, panel selection)', () => {
  it('splitClip: the playhead snapped to the frame, one undo step, selects the new right clip', async () => {
    const f = fixture({ selected: [{ trackId: 't', clipId: 'c' }] });
    const r = await result(f.run('timeline.splitClip'));
    expect(r).toMatchObject({ ok: true, track: 't', file: 'main' });
    expect(f.clips().map((c) => [c.start, c.duration])).toEqual([
      [0, 10 * TPF],
      [10 * TPF, TR * 4 - 10 * TPF],
    ]);
    expect(f.undos()).toBe(1);
    expect(f.state.selects).toEqual([{ trackId: 't', clipId: r['clipId'] as string }]);
    expect(r['clipId']).not.toBe('c');
  });

  it('a split inside an ease segment hints that the segment was re-shaped (0035 amendment)', async () => {
    const f = fixture({ selected: [{ trackId: 't', clipId: 'c' }], ease: true });
    expect(await result(f.run('timeline.splitClip'))).toMatchObject({ ok: true });
    expect(f.state.hints).toEqual(['The eased segment at the cut was re-shaped']);
    const g = fixture({ selected: [{ trackId: 't', clipId: 'c' }] });
    await g.run('timeline.splitClip');
    expect(g.state.hints).toEqual([]);
  });

  it('acts on the clip under the playhead of the picked track when nothing is selected', async () => {
    const f = fixture({ row: 't' });
    expect(await result(f.run('timeline.splitClip'))).toMatchObject({ ok: true });
    expect(f.clips()).toHaveLength(2);
  });

  it('a refusal answers {ok:false, reason, message}, shows the message as a hint and edits nothing', async () => {
    const f = fixture({ selected: [{ trackId: 't', clipId: 'c' }] });
    f.state.playhead = 0;
    const r = await result(f.run('timeline.splitClip'));
    expect(r).toMatchObject({ ok: false, reason: 'at-edge' });
    expect(f.state.hints).toEqual([r['message']]);
    expect(f.undos()).toBe(0);
  });

  it('nothing selected and nothing under the playhead: no-clip (hint)', async () => {
    const f = fixture();
    const r = await result(f.run('timeline.splitClip'));
    expect(r).toMatchObject({ ok: false, reason: 'no-clip' });
    expect(f.state.hints).toHaveLength(1);
  });

  it('trimClipEnd / trimClipStart move the edge to the playhead', async () => {
    const f = fixture({ selected: [{ trackId: 't', clipId: 'c' }] });
    f.state.playhead = 20 * TPF;
    expect(await result(f.run('timeline.trimClipEnd'))).toMatchObject({ ok: true, clipId: 'c' });
    expect(f.clips()[0]).toMatchObject({ start: 0, duration: 20 * TPF });
    f.state.playhead = 5 * TPF;
    expect(await result(f.run('timeline.trimClipStart'))).toMatchObject({ ok: true, clipId: 'c' });
    expect(f.clips()[0]).toMatchObject({ start: 5 * TPF, duration: 15 * TPF });
    expect(f.undos()).toBe(2);
  });

  it('duplicateClip: refused when the gap is too small; ok after a trim', async () => {
    const f = fixture({ selected: [{ trackId: 't', clipId: 'c' }] });
    f.state.playhead = 10 * TPF;
    await f.run('timeline.trimClipEnd');
    const r = await result(f.run('timeline.duplicateClip'));
    expect(r).toMatchObject({ ok: true, track: 't' });
    expect(f.clips()).toHaveLength(2);
    expect(f.clips()[1]!.start).toBe(10 * TPF);
  });

  it('copyClip / pasteClip: panel-local clipboard, paste on the picked track at the playhead', async () => {
    const f = fixture({ selected: [{ trackId: 't', clipId: 'c' }], row: 't' });
    expect(await result(f.run('timeline.pasteClip'))).toMatchObject({
      ok: false,
      reason: 'empty-clipboard',
    });
    expect(await result(f.run('timeline.copyClip'))).toMatchObject({ ok: true, clipId: 'c' });
    f.state.selected = [];
    f.state.playhead = 5 * TPF;
    // inside clip c: overlap refusal (nothing changes)
    expect(await result(f.run('timeline.pasteClip'))).toMatchObject({
      ok: false,
      reason: 'overlap',
    });
    f.state.playhead = 5 * TPF;
    f.state.selected = [{ trackId: 't', clipId: 'c' }];
    f.state.playhead = 5 * TPF;
    await f.run('timeline.trimClipEnd'); // clip c is now 0..5 frames
    f.state.selected = [];
    f.state.playhead = 20 * TPF;
    const r = await result(f.run('timeline.pasteClip'));
    expect(r).toMatchObject({ ok: true, track: 't' });
    expect(f.clips().map((c) => c.start)).toEqual([0, 20 * TPF]);
  });

  it('addClip in a gap (after a trim)', async () => {
    const f = fixture({ row: 't', selected: [{ trackId: 't', clipId: 'c' }] });
    f.state.playhead = 10 * TPF;
    await f.run('timeline.trimClipEnd');
    f.state.selected = [];
    f.state.playhead = 30 * TPF;
    const r = await result(f.run('timeline.addClip'));
    expect(r).toMatchObject({ ok: true, track: 't' });
    expect(f.clips()).toHaveLength(2);
    // inside a clip: refused
    f.state.playhead = 3 * TPF;
    expect(await result(f.run('timeline.addClip'))).toMatchObject({ ok: false, reason: 'in-clip' });
  });

  it('read-only panel: disabled', async () => {
    const f = fixture({ selected: [{ trackId: 't', clipId: 'c' }] });
    f.state.editable = false;
    expect(await code(f.run('timeline.splitClip'))).toBe('disabled');
  });
});

describe('clip commands (api)', () => {
  it('works without a panel with {track, clip, tick}; answers {ok:true, clipId}', async () => {
    const f = fixture({ panel: false });
    const r = await result(
      f.run('timeline.splitClip', { name: 'main', track: 't', clip: 'c', tick: 8 * TPF }),
    );
    expect(r).toMatchObject({ ok: true, track: 't' });
    expect(f.clips().map((c) => c.start)).toEqual([0, 8 * TPF]);
    expect(f.undos()).toBe(1);
  });

  it('tick, name are required without a panel; bad args are invalid', async () => {
    const f = fixture({ panel: false });
    expect(await code(f.run('timeline.splitClip', { track: 't', clip: 'c', tick: 400 }))).toBe(
      'disabled',
    );
    expect(await code(f.run('timeline.splitClip', { name: 'main', track: 't', clip: 'c' }))).toBe(
      'invalid',
    );
    expect(await code(f.run('timeline.splitClip', { name: 'zzz', tick: 1, track: 't' }))).toBe(
      'invalid',
    );
    expect(await code(f.run('timeline.splitClip', { tick: -1 }))).toBe('invalid');
  });

  it('{track} alone picks the clip under the tick; no clip there is a refusal answer', async () => {
    const f = fixture({ panel: false });
    expect(
      await result(f.run('timeline.splitClip', { name: 'main', track: 't', tick: TR * 6 })),
    ).toMatchObject({ ok: false, reason: 'no-clip' });
    expect(
      await result(f.run('timeline.splitClip', { name: 'main', track: 't', tick: TR })),
    ).toMatchObject({ ok: true });
  });

  it('{clip} alone finds its track; an unknown clip / track is a refusal (M2)', async () => {
    const f = fixture({ selected: [{ trackId: 't', clipId: 'c' }] });
    expect(await result(f.run('timeline.splitClip', { clip: 'zz', tick: 8 * TPF }))).toMatchObject({
      ok: false,
      reason: 'no-clip',
    });
    expect(
      await result(f.run('timeline.splitClip', { track: 'nope', clip: 'c', tick: 8 * TPF })),
    ).toMatchObject({ ok: false });
    expect(f.clips()).toHaveLength(1);
    expect(await result(f.run('timeline.splitClip', { clip: 'c', tick: 8 * TPF }))).toMatchObject({
      ok: true,
      track: 't',
    });
    expect(f.clips().map((c) => c.start)).toEqual([0, 8 * TPF]);
  });

  it('{clip} alone ignores the panel selection (another clip selected)', async () => {
    const f = fixture({ selected: [{ trackId: 't', clipId: 'c' }] });
    await f.run('timeline.splitClip', { clip: 'c', tick: 8 * TPF });
    const second = f.clips()[1]!.id;
    const r = await result(f.run('timeline.splitClip', { clip: second, tick: 12 * TPF }));
    expect(r).toMatchObject({ ok: true, track: 't' });
    expect(f.clips().map((c) => c.start)).toEqual([0, 8 * TPF, 12 * TPF]);
  });

  it('another file by {name}: never the panel state; explicit args are required (M2)', async () => {
    const f = fixture({ selected: [{ trackId: 't', clipId: 'c' }] });
    applyTimelineSnapshot(f.docs, {
      seq: 2,
      timelines: [
        { name: 'main', status: 'ok', timeline: baseAsset(), rev: 1 },
        { name: 'other', status: 'ok', timeline: baseAsset(), rev: 1 },
      ],
    });
    // nothing named: no panel selection / playhead is borrowed
    expect(await code(f.run('timeline.splitClip', { name: 'other' }))).toBe('invalid');
    expect(
      await result(f.run('timeline.splitClip', { name: 'other', tick: 8 * TPF })),
    ).toMatchObject({
      ok: false,
      reason: 'no-clip',
    });
    expect(await result(f.run('timeline.addClip', { name: 'other', tick: 8 * TPF }))).toMatchObject(
      {
        ok: false,
        reason: 'no-track',
      },
    );
    expect(f.state.hints).toEqual([]);
    expect(f.state.selects).toEqual([]);
    const other = () =>
      (timelineDoc(f.docs, 'other')!.tracks[0] as unknown as { clips: unknown[] }).clips;
    expect(other()).toHaveLength(1);
    expect(
      await result(f.run('timeline.splitClip', { name: 'other', clip: 'c', tick: 8 * TPF })),
    ).toMatchObject({ ok: true, file: 'other' });
    expect(other()).toHaveLength(2);
    expect(f.clips()).toHaveLength(1);
    expect(f.state.selects).toEqual([]);
  });

  it("paste / add go to the picked row, over the selected clip's track (S2)", async () => {
    const f = fixture({ selected: [{ trackId: 't', clipId: 'c' }], row: 'u' });
    const asset = baseAsset();
    asset.tracks.push({ id: 'u', kind: 'property', binding: 'Cam', clips: [] } as never);
    applyTimelineSnapshot(f.docs, {
      seq: 2,
      timelines: [{ name: 'main', status: 'ok', timeline: asset, rev: 2 }],
    });
    const on = (id: string) =>
      (
        timelineDoc(f.docs, 'main')!.tracks.find((t) => t.id === id) as unknown as {
          clips: unknown[];
        }
      ).clips.length;
    await f.run('timeline.copyClip');
    expect(await result(f.run('timeline.pasteClip'))).toMatchObject({ ok: true, track: 'u' });
    expect([on('t'), on('u')]).toEqual([1, 1]);
    // no row picked: the selected clip's track (refused: it overlaps the clip there)
    f.state.row = null;
    expect(await result(f.run('timeline.pasteClip'))).toMatchObject({
      ok: false,
      reason: 'overlap',
    });
    expect([on('t'), on('u')]).toEqual([1, 1]);
  });

  describe('paste falls back to the copied clip track (CP1)', () => {
    const copied = async () => {
      const f = fixture({ selected: [{ trackId: 't', clipId: 'c' }], row: 't' });
      await f.run('timeline.copyClip');
      // click on empty lane space: no clip selected, no row picked
      f.state.selected = [];
      f.state.row = null;
      f.state.playhead = 500 * TPF;
      return f;
    };
    const setAsset = (f: Awaited<ReturnType<typeof copied>>, asset: ReturnType<typeof baseAsset>) =>
      applyTimelineSnapshot(f.docs, {
        seq: 2,
        timelines: [{ name: 'main', status: 'ok', timeline: asset, rev: 2 }],
      });

    it('pastes on the track the clip was copied from when nothing else is picked', async () => {
      const f = await copied();
      expect(await result(f.run('timeline.pasteClip'))).toMatchObject({ ok: true, track: 't' });
      expect(f.clips().map((c) => c.start)).toEqual([0, 500 * TPF]);
    });

    it('a picked row wins over the fallback', async () => {
      const f = await copied();
      const asset = baseAsset();
      asset.tracks.push({ id: 'u', kind: 'property', binding: 'Cam', clips: [] } as never);
      setAsset(f, asset);
      f.state.row = 'u';
      expect(await result(f.run('timeline.pasteClip'))).toMatchObject({ ok: true, track: 'u' });
    });

    it('refuses with an actionable message when the source track is gone', async () => {
      const f = await copied();
      const asset = baseAsset();
      asset.tracks = [];
      setAsset(f, asset);
      expect(await result(f.run('timeline.pasteClip'))).toMatchObject({
        ok: false,
        reason: 'no-track',
        message: 'click a track row (the name on the left), then paste',
      });
    });
  });

  it('the most recent pick wins, both orders (S2, pickedRowTrack)', () => {
    // row picked after the clip: the row is the target
    expect(pickedRowTrack('u', true, 'row')).toBe('u');
    // clip picked after the row: the row is hidden, the clip's track is the target
    expect(pickedRowTrack('u', true, 'clip')).toBeNull();
    // no clip selected: the row stays whatever came last
    expect(pickedRowTrack('u', false, 'clip')).toBe('u');
    expect(pickedRowTrack(null, true, 'row')).toBeNull();
  });

  it('keys / palette need the panel focus, the API does not', () => {
    const f = fixture({ focused: false, selected: [{ trackId: 't', clipId: 'c' }] });
    for (const id of [
      'timeline.splitClip',
      'timeline.addClip',
      'timeline.duplicateClip',
      'timeline.copyClip',
      'timeline.pasteClip',
      'timeline.trimClipStart',
      'timeline.trimClipEnd',
    ])
      expect(execCommand(f.reg, id), id).toBe(false);
    expect(f.clips()).toHaveLength(1);
    f.focus.on = true;
    expect(execCommand(f.reg, 'timeline.splitClip')).toBe(true);
  });
});

describe('clip keys', () => {
  const ev = (key: string, m = '', code?: string) => ({
    key,
    ...(code ? { code } : {}),
    metaKey: m.includes('M'),
    ctrlKey: false,
    shiftKey: m.includes('S'),
    altKey: m.includes('A'),
    preventDefault: () => {},
    stopPropagation: () => {},
  });
  const entries = keymapFor('editor').map((entry) => ({ entry, chord: parseChord(entry.key) }));

  function keyReg(panelFocused: boolean) {
    const reg = createCommandRegistry();
    const runs: string[] = [];
    for (const id of new Set(KEYMAP.map((e) => e.command))) {
      registerCommand(reg, {
        id,
        title: id,
        run: () => void runs.push(id),
        // CA7 / KC2: the marker and key rows on the same keys are disabled without things to act on
        // G3-5: the vfx.* rows are enabled only with the VFX panel focused (not here)
        enabled: () =>
          id.startsWith('vfx.')
            ? false
            : id.startsWith('timeline.')
              ? panelFocused && !/(Markers?|Keys)$/.test(id)
              : true,
      });
    }
    return { reg, runs };
  }

  it('inside the panel Mod+Shift+D splits (shadows captureDebug.toggle); outside it toggles the debug', async () => {
    const inside = keyReg(true);
    await dispatchKey(inside.reg, entries, ev('d', 'MS'), 'mac');
    expect(inside.runs).toEqual(['timeline.splitClip']);
    const outside = keyReg(false);
    await dispatchKey(outside.reg, entries, ev('d', 'MS'), 'mac');
    expect(outside.runs).toEqual(['captureDebug.toggle']);
  });

  it('Alt+[ / Alt+] trim (also with the macOS Option characters), Mod+D duplicates, Mod+C / Mod+V', async () => {
    const k = keyReg(true);
    await dispatchKey(k.reg, entries, ev('[', 'A'), 'other');
    await dispatchKey(k.reg, entries, ev('“', 'A', 'BracketLeft'), 'mac');
    await dispatchKey(k.reg, entries, ev(']', 'A'), 'other');
    await dispatchKey(k.reg, entries, ev('d', 'M'), 'mac');
    await dispatchKey(k.reg, entries, ev('c', 'M'), 'mac');
    await dispatchKey(k.reg, entries, ev('v', 'M'), 'mac');
    expect(k.runs).toEqual([
      'timeline.trimClipStart',
      'timeline.trimClipStart',
      'timeline.trimClipEnd',
      'timeline.duplicateClip',
      'timeline.copyClip',
      'timeline.pasteClip',
    ]);
  });

  it('outside the panel (or in a text field: the commands are disabled) Mod+D is scene.duplicate, Mod+C / Mod+V are left to the page', async () => {
    const k = keyReg(false);
    await dispatchKey(k.reg, entries, ev('d', 'M'), 'mac');
    expect(k.runs).toEqual(['scene.duplicate']);
    const prevented: string[] = [];
    for (const key of ['c', 'v']) {
      const e = { ...ev(key, 'M'), preventDefault: () => prevented.push(key) };
      expect(await dispatchKey(k.reg, entries, e, 'mac')).toBeNull();
    }
    expect(prevented).toEqual([]);
  });
});
