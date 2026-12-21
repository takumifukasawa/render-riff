import { describe, expect, it } from 'vitest';
import type { TimelineAsset } from '@render-riff/timeline';
import { runCommandFromApi } from '../api/commands-api';
import { createCommandRegistry, registerCommands } from '../commands/registry';
import { timelineEditCommands } from './commands';
import type { ClipPanelContext, TimelinePanelHandle } from './commands-panel';
import { applyTimelineSnapshot, createTimelineDocs, timelineDoc, timelineDocFile } from './docs';
import { retimedAsset } from './gesture-fixtures';
import type { ClipRef, GestureClip } from './gesture-refs';

/** LS3: timeline.setClipSpeed / timeline.setClipLoop through commands.run. */

function fixture(opts: { panel?: boolean; selected?: ClipRef[]; asset?: TimelineAsset } = {}) {
  const docs = createTimelineDocs({
    save: () => new Promise(() => {}),
    log: () => {},
    setTimer: () => 0,
    clearTimer: () => {},
  });
  applyTimelineSnapshot(docs, {
    seq: 1,
    timelines: [{ name: 'main', status: 'ok', timeline: opts.asset ?? retimedAsset({}), rev: 1 }],
  });
  const hints: string[] = [];
  const ctx: ClipPanelContext = {
    selectedClips: () => opts.selected ?? [],
    trackId: () => null,
    playhead: () => 0,
    editable: () => true,
    hint: (m) => hints.push(m),
    select: () => {},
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
  const reg = createCommandRegistry();
  registerCommands(
    reg,
    timelineEditCommands({
      docs: () => docs,
      transport: () => ({}) as never,
      panel: () => panel,
      focused: () => true,
    }),
  );
  const run = async (id: string, args?: unknown) =>
    ((await runCommandFromApi(reg, { id, args })) as { result: Record<string, unknown> }).result;
  const clip = (id = 'c1') =>
    (
      timelineDoc(docs, 'main')!.tracks.find((t) => t.id === 'mv') as unknown as {
        clips: GestureClip[];
      }
    ).clips.find((c) => c.id === id)!;
  const undos = () => timelineDocFile(docs, 'main')!.history!.undo.length;
  return { run, clip, undos, hints };
}

describe('timeline.setClipSpeed', () => {
  it('API: {track, clip, speed, name}: one undo step, the answer carries the new length', async () => {
    const f = fixture({ panel: false });
    const r = await f.run('timeline.setClipSpeed', {
      track: 'mv',
      clip: 'c1',
      speed: 2,
      name: 'main',
    });
    expect(r).toEqual({
      ok: true,
      file: 'main',
      track: 'mv',
      clipId: 'c1',
      speed: 2,
      loop: null,
      duration: 4000,
    });
    expect(f.clip()).toMatchObject({ speed: 2, duration: 4000 });
    expect(f.undos()).toBe(1);
  });
  it('editor: the selected clip; a refusal is data and a panel hint', async () => {
    const f = fixture({ selected: [{ trackId: 'mv', clipId: 'c1' }] });
    const r = await f.run('timeline.setClipSpeed', { speed: 0.25 });
    expect(r).toMatchObject({ ok: false, reason: 'overlap' });
    expect(f.hints).toHaveLength(1);
    expect(f.undos()).toBe(0);
  });
  it('no clip: a refusal that says what to pass', async () => {
    const f = fixture({ panel: false });
    const r = await f.run('timeline.setClipSpeed', { speed: 2, name: 'main' });
    expect(r).toMatchObject({ ok: false, reason: 'no-clip' });
  });
});

describe('timeline.setClipLoop', () => {
  it('ticks sets, null clears, absent takes the default; one undo step each', async () => {
    const f = fixture({ panel: false });
    const base = { track: 'mv', clip: 'c1', name: 'main' };
    expect(await f.run('timeline.setClipLoop', { ...base, ticks: 2000 })).toMatchObject({
      ok: true,
      loop: 2000,
      speed: 1,
      duration: 8000,
    });
    expect(f.clip().loop).toEqual({ ticks: 2000 });
    await f.run('timeline.setClipLoop', { ...base, ticks: null });
    expect(f.clip().loop).toBeUndefined();
    await f.run('timeline.setClipLoop', base);
    expect(f.clip().loop).toEqual({ ticks: 8000 });
    expect(f.undos()).toBe(3);
  });
  it('an activation clip is refused (not-curve-clip)', async () => {
    const f = fixture({ panel: false });
    const r = await f.run('timeline.setClipLoop', { track: 'act', clip: 'a1', name: 'main' });
    expect(r).toMatchObject({ ok: false, reason: 'not-curve-clip' });
  });
});

describe('clip commands on a retimed clip (Q-LS3 a)', () => {
  it('splitClip / trimClipStart answer retimed with the message', async () => {
    const f = fixture({ panel: false, asset: retimedAsset({ speed: 2 }) });
    for (const id of ['timeline.splitClip', 'timeline.trimClipStart']) {
      const r = await f.run(id, { track: 'mv', clip: 'c1', tick: 5000, name: 'main' });
      expect(r).toMatchObject({ ok: false, reason: 'retimed' });
      expect(String(r['message'])).toMatch(/speed 1/);
    }
  });
});
