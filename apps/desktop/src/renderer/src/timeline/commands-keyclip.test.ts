import { describe, expect, it } from 'vitest';
import { createTimelineAsset, type TimelineAsset } from '@render-riff/timeline';
import { runCommandFromApi } from '../api/commands-api';
import { parseChord } from '../commands/chord';
import { keymapFor } from '../commands/keymap';
import { createCommandRegistry, registerCommands } from '../commands/registry';
import { dispatchKey } from '../commands/window-commands';
import { createClipClipboardStore } from './clip-commands';
import { timelineEditCommands } from './commands';
import { createKeyClipboardStore } from './commands-keyclip';
import { createMarkerClipboardStore } from './commands-markers';
import type { TimelinePanelHandle } from './commands-panel';
import {
  applyTimelineSnapshot,
  beginTimelineDocTx,
  createTimelineDocs,
  timelineDoc,
  timelineDocFile,
} from './docs';
import type { ClipRef, KeyRef } from './gesture-refs';

/** KC2: the key copy / paste / duplicate commands through commands.run and the keymap. */

const TPF = 400; // 60 fps
const X = 'transform.t:0';

const lin = (tick: number, value: number) => ({ tick, value, interpolation: 'linear' }) as never;

const baseAsset = (): TimelineAsset => ({
  ...createTimelineAsset(240_000),
  tracks: [
    {
      id: 't',
      kind: 'property',
      binding: 'Cam',
      clips: [
        {
          id: 'c',
          start: 0,
          duration: 8000,
          curves: [
            { property: 'transform.t', channel: 0, keys: [lin(0, 0), lin(800, 1), lin(1600, 2)] },
          ],
        },
        { id: 'd', start: 20000, duration: 4000, curves: [] },
      ],
    },
    { id: 'ev', kind: 'event', binding: 'Cam', markers: [{ id: 'm1', tick: 400, event: 'hit' }] },
  ],
});

const ref = (tick: number, clipId = 'c'): KeyRef => ({ trackId: 't', clipId, curve: X, tick });

function fixture(
  opts: {
    panel?: boolean;
    focused?: boolean;
    keys?: KeyRef[];
    clips?: ClipRef[];
    row?: string | null;
    editable?: boolean;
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
    timelines: [{ name: 'main', status: 'ok', timeline: baseAsset(), rev: 1 }],
  });
  const state = {
    playhead: 10 * TPF + 123, // snapped to frame 10 = tick 4000
    keys: opts.keys ?? ([] as KeyRef[]),
    clips: opts.clips ?? ([] as ClipRef[]),
    row: opts.row ?? null,
    editable: opts.editable ?? true,
    hints: [] as string[],
    selects: [] as KeyRef[][],
  };
  const panel =
    opts.panel === false
      ? null
      : ({
          timeline: () => 'main',
          playing: () => true,
          addKey: () => 0,
          deleteSelection: () => 0,
          frameAll: () => 0,
          clips: {
            selectedClips: () => state.clips,
            trackId: () => state.row,
            playhead: () => state.playhead,
            editable: () => state.editable,
            hint: (m: string) => state.hints.push(m),
            select: () => {},
          },
          keys: {
            selected: () => state.keys,
            trackId: () => state.row ?? state.clips[0]?.trackId ?? null,
            playhead: () => state.playhead,
            editable: () => state.editable,
            hint: (m: string) => state.hints.push(m),
            select: (r: readonly KeyRef[]) => state.selects.push([...r]),
          },
        } as TimelinePanelHandle);
  const focus = { on: opts.focused ?? true };
  const clipboard = createClipClipboardStore();
  const markerClipboard = createMarkerClipboardStore();
  const keyClipboard = createKeyClipboardStore();
  const reg = createCommandRegistry();
  registerCommands(
    reg,
    timelineEditCommands({
      docs: () => docs,
      transport: () => ({}) as never,
      panel: () => panel,
      focused: () => focus.on,
      clipboard,
      markerClipboard,
      keyClipboard,
    }),
  );
  const run = (id: string, args?: unknown) => runCommandFromApi(reg, { id, args });
  const ticks = (clip = 'c') =>
    (
      timelineDoc(docs, 'main')!.tracks[0] as unknown as {
        clips: { id: string; duration: number; curves: { keys: { tick: number }[] }[] }[];
      }
    ).clips
      .find((c) => c.id === clip)!
      .curves[0]?.keys.map((k) => k.tick);
  const undos = () => timelineDocFile(docs, 'main')!.history!.undo.length;
  return { reg, docs, run, state, focus, ticks, undos, clipboard, keyClipboard, markerClipboard };
}

const result = async (p: Promise<unknown>) =>
  ((await p) as { result: Record<string, unknown> }).result;
const code = (p: Promise<unknown>): Promise<string | null> =>
  p.then(
    () => null,
    (e: { apiError?: { code: string } }) => e.apiError?.code ?? 'other',
  );

describe('key copy / paste / duplicate commands (editor)', () => {
  it('copy then paste: the earliest key on the playhead (edit snap), one undo step, the keys are selected', async () => {
    const f = fixture({ keys: [ref(800), ref(1600)] });
    expect(await result(f.run('timeline.copyKeys'))).toMatchObject({
      ok: true,
      file: 'main',
      track: 't',
      keys: [
        { clip: 'c', curve: X, tick: 800 },
        { clip: 'c', curve: X, tick: 1600 },
      ],
    });
    expect(f.undos()).toBe(0);
    const r = await result(f.run('timeline.pasteKeys'));
    expect(r).toMatchObject({ ok: true, file: 'main', track: 't', clip: 'c' });
    expect(f.ticks()).toEqual([0, 800, 1600, 4000, 4800]);
    expect(f.undos()).toBe(1);
    expect(f.state.selects).toEqual([[ref(4000), ref(4800)]]);
  });

  it('paste works while the clipboard was copied through the API with {track, keys}', async () => {
    const f = fixture({ panel: false });
    expect(
      await result(
        f.run('timeline.copyKeys', {
          name: 'main',
          track: 't',
          keys: [{ clip: 'c', curve: X, tick: 0 }],
        }),
      ),
    ).toMatchObject({ ok: true, track: 't' });
    expect(await code(f.run('timeline.pasteKeys', { name: 'main' }))).toBe('invalid'); // no panel: tick is required
    expect(await result(f.run('timeline.pasteKeys', { name: 'main', tick: 2400 }))).toMatchObject({
      ok: true,
      track: 't',
      clip: 'c',
    });
    expect(f.ticks()).toEqual([0, 800, 1600, 2400]);
  });

  it('duplicate: one display frame after the latest key, the clipboard is untouched', async () => {
    const f = fixture({ keys: [ref(0), ref(800)] });
    const r = await result(f.run('timeline.duplicateKeys'));
    expect(r).toMatchObject({ ok: true, track: 't', clip: 'c' });
    // latest 800 + 1 frame = 1200: copies at 1200 and 2000
    expect(f.ticks()).toEqual([0, 800, 1200, 1600, 2000]);
    expect(f.undos()).toBe(1);
    expect(f.keyClipboard.get()).toBeNull();
  });

  it('refusals are answered as data and shown in the panel; nothing is edited', async () => {
    const f = fixture({ keys: [ref(0)] });
    expect(await result(f.run('timeline.pasteKeys'))).toMatchObject({
      ok: false,
      reason: 'empty-clipboard',
    });
    f.state.keys = [];
    expect(await result(f.run('timeline.copyKeys'))).toMatchObject({
      ok: false,
      reason: 'empty-clipboard',
    });
    expect(f.state.hints.length).toBe(2);
    f.state.keys = [ref(0)];
    await f.run('timeline.copyKeys');
    f.state.playhead = 12 * TPF * 100; // 480000: past the timeline, no clip
    const r = await result(f.run('timeline.pasteKeys'));
    expect(r).toMatchObject({ ok: false, reason: 'no-clip' });
    expect(f.undos()).toBe(0);
    expect(f.state.hints.at(-1)).toBe((r as { message: string }).message);
  });

  it('{keys} without {track} is refused with no-track', async () => {
    const f = fixture({ panel: false });
    const r = await result(
      f.run('timeline.copyKeys', { name: 'main', keys: [{ clip: 'c', curve: X, tick: 0 }] }),
    );
    expect(r).toMatchObject({ ok: false, reason: 'no-track' });
  });

  it('a read-only panel answers disabled', async () => {
    const f = fixture({ keys: [ref(0)], editable: false });
    expect(await code(f.run('timeline.copyKeys'))).toBe('disabled');
  });
});

describe('KCR review fixes', () => {
  it('busy (a drag in progress): paste / duplicate / copy answer a refusal and hint, not an ApiError', async () => {
    const f = fixture({ keys: [ref(0), ref(800)] });
    await f.run('timeline.copyKeys');
    expect(beginTimelineDocTx(f.docs, 'main', 'replace', 'drag')).toBe(true);
    const p = await result(f.run('timeline.pasteKeys'));
    expect(p).toMatchObject({ ok: false, reason: 'busy' });
    const d = await result(f.run('timeline.duplicateKeys'));
    expect(d).toMatchObject({ ok: false, reason: 'busy' });
    expect(f.state.hints).toEqual([
      (p as { message: string }).message,
      (d as { message: string }).message,
    ]);
    expect(f.state.selects).toEqual([]);
  });

  it('busy also answers a refusal for the clip and marker paste / add commands', async () => {
    const f = fixture({ clips: [{ trackId: 't', clipId: 'c' }], row: 'ev' });
    await f.run('timeline.copyClip');
    f.state.row = 't';
    expect(beginTimelineDocTx(f.docs, 'main', 'replace', 'drag')).toBe(true);
    f.state.row = 't';
    f.state.clips = [{ trackId: 't', clipId: 'd' }];
    await f.run('timeline.copyClip');
    expect(await result(f.run('timeline.duplicateClip'))).toMatchObject({
      ok: false,
      reason: 'busy',
    });
    await f.run('timeline.copyMarkers', { track: 'ev', markers: ['m1'] });
    f.state.row = 'ev';
    expect(await result(f.run('timeline.pasteMarkers', { track: 'ev', tick: 4000 }))).toMatchObject(
      {
        ok: false,
        reason: 'busy',
      },
    );
    expect(await result(f.run('timeline.addMarker', { track: 'ev', tick: 2000 }))).toMatchObject({
      ok: false,
      reason: 'busy',
    });
  });

  it('an explicit tick must be an integer >= 0: else a refusal, nothing edited', async () => {
    const f = fixture({ keys: [ref(0)] });
    await f.run('timeline.copyKeys');
    for (const tick of [1.5, -400]) {
      const r = await result(f.run('timeline.pasteKeys', { tick }));
      expect(r).toMatchObject({ ok: false, reason: 'invalid-tick' });
    }
    expect(f.undos()).toBe(0);
    expect(f.state.hints.length).toBe(2);
  });

  it('the copy answer lists the keys actually copied (deduped, resolved)', async () => {
    const f = fixture({ keys: [ref(800), ref(800), ref(777), ref(1600)] });
    const r = await result(f.run('timeline.copyKeys'));
    expect(r.keys).toEqual([
      { clip: 'c', curve: X, tick: 800 },
      { clip: 'c', curve: X, tick: 1600 },
    ]);
  });

  it('paste works while the transport plays', async () => {
    const f = fixture({ keys: [ref(0)] });
    await f.run('timeline.copyKeys');
    expect(await result(f.run('timeline.pasteKeys'))).toMatchObject({ ok: true });
    expect(f.ticks()).toEqual([0, 800, 1600, 4000]);
  });

  it('keys with ease custom:<name> copy and paste as they are', async () => {
    const f = fixture({ keys: [ref(800)] });
    const doc = timelineDoc(f.docs, 'main') as unknown as {
      easings?: unknown;
      tracks: { clips: { curves: { keys: Record<string, unknown>[] }[] }[] }[];
    };
    doc.easings = {
      swoosh: {
        keys: [
          { x: 0, y: 0, interpolation: 'linear' },
          { x: 1, y: 1, interpolation: 'linear' },
        ],
      },
    };
    Object.assign(doc.tracks[0]!.clips[0]!.curves[0]!.keys[1]!, {
      interpolation: 'ease',
      ease: 'custom:swoosh',
    });
    await f.run('timeline.copyKeys');
    expect(await result(f.run('timeline.pasteKeys'))).toMatchObject({ ok: true });
    const keys = (timelineDoc(f.docs, 'main') as unknown as typeof doc).tracks[0]!.clips[0]!
      .curves[0]!.keys;
    expect(keys.find((k) => k.tick === 4000)).toMatchObject({
      interpolation: 'ease',
      ease: 'custom:swoosh',
    });
  });
});

describe('enabled rules and the last copied kind (keymap fall-through)', () => {
  const ev = (key: string, m = '') => ({
    key,
    metaKey: m.includes('M'),
    ctrlKey: false,
    shiftKey: m.includes('S'),
    altKey: false,
    preventDefault: () => {},
    stopPropagation: () => {},
  });
  const entries = keymapFor('editor').map((entry) => ({ entry, chord: parseChord(entry.key) }));
  const press = (f: ReturnType<typeof fixture>, key: string) =>
    dispatchKey(f.reg, entries, ev(key, 'M'), 'mac');

  it('stale refs only: hasKeys is false, so Mod+C falls through to the clip copy', async () => {
    const f = fixture({ keys: [ref(0, 'gone')], clips: [{ trackId: 't', clipId: 'c' }] });
    expect(press(f, 'c')).toBe('timeline.copyClip');
    expect(f.keyClipboard.get()).toBeNull();
    expect(f.clipboard.get()).not.toBeNull();
  });

  it('keys selected: Mod+C copies keys, Mod+D duplicates keys, then Mod+V pastes keys', async () => {
    const f = fixture({ keys: [ref(0)] });
    expect(press(f, 'c')).toBe('timeline.copyKeys');
    expect(press(f, 'v')).toBe('timeline.pasteKeys');
    expect(press(f, 'd')).toBe('timeline.duplicateKeys');
  });

  it('keys and a clip selected: copyKeys wins; no keys: the clip rows run', async () => {
    const f = fixture({ keys: [ref(0)], clips: [{ trackId: 't', clipId: 'c' }] });
    expect(press(f, 'c')).toBe('timeline.copyKeys');
    expect(press(f, 'd')).toBe('timeline.duplicateKeys');
    f.state.keys = [];
    expect(press(f, 'd')).toBe('timeline.duplicateClip');
  });

  it('key copy then clip copy: Mod+V pastes the clip, not the stale keys (and the reverse)', async () => {
    const f = fixture({ keys: [ref(0)] });
    expect(press(f, 'c')).toBe('timeline.copyKeys');
    expect(f.keyClipboard.get()).not.toBeNull();
    // keys deselected, a clip selected: Mod+V still pastes the keys until a clip is copied
    f.state.keys = [];
    f.state.clips = [{ trackId: 't', clipId: 'd' }];
    expect(press(f, 'v')).toBe('timeline.pasteKeys');
    expect(press(f, 'c')).toBe('timeline.copyClip');
    expect(f.keyClipboard.get()).toBeNull();
    expect(press(f, 'v')).toBe('timeline.pasteClip');
    // copy keys again: the clip clipboard is cleared, Mod+V pastes keys
    f.state.keys = [ref(0)];
    expect(press(f, 'c')).toBe('timeline.copyKeys');
    expect(f.clipboard.get()).toBeNull();
    expect(press(f, 'v')).toBe('timeline.pasteKeys');
  });

  it('copying markers clears the key clipboard (and key copy clears the marker clipboard)', async () => {
    const f = fixture({ keys: [ref(0)] });
    press(f, 'c');
    expect(f.keyClipboard.get()).not.toBeNull();
    await f.run('timeline.copyMarkers', { track: 'ev', markers: ['m1'] });
    expect(f.markerClipboard.get()).not.toBeNull();
    expect(f.keyClipboard.get()).toBeNull();
    press(f, 'c');
    expect(f.markerClipboard.get()).toBeNull();
  });

  it('without focus the key rows are disabled; the API source is always enabled', async () => {
    const f = fixture({ keys: [ref(0)], focused: false });
    expect(press(f, 'c')).not.toBe('timeline.copyKeys');
    expect(await result(f.run('timeline.copyKeys'))).toMatchObject({ ok: true });
  });
});
