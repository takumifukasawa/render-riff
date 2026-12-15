import { beforeEach, describe, expect, it } from 'vitest';
import { createTimelineAsset, type TimelineAsset } from '@render-riff/timeline';
import { runCommandFromApi } from '../api/commands-api';
import { createCommandRegistry, registerCommands } from '../commands/registry';
import { KEYMAP } from '../commands/keymap';
import { timelineEditCommands } from './commands';
import type { TimelinePanelHandle } from './commands-panel';
import { applyTimelineSnapshot, createTimelineDocs, timelineDoc, timelineDocFile } from './docs';
import { getTimeUnit, setTimeUnit, snapTargetFor, timeUnitFor } from './time-unit';

/** CA6 (decision 0037 §8): the tempo commands through commands.run. */
const TR = 24_000;

function fixture(tempo?: TimelineAsset['tempo'], withPanel = true) {
  const docs = createTimelineDocs({
    save: () => new Promise(() => {}),
    log: () => {},
    setTimer: () => 0,
    clearTimer: () => {},
  });
  const asset: TimelineAsset = { ...createTimelineAsset(TR * 10), ...(tempo ? { tempo } : {}) };
  applyTimelineSnapshot(docs, {
    seq: 1,
    timelines: [{ name: 'main', status: 'ok', timeline: asset, rev: 1 }],
  });
  const hints: string[] = [];
  const panel = withPanel
    ? ({
        timeline: () => 'main',
        addKey: () => 0,
        deleteSelection: () => 0,
        frameAll: () => 0,
        clips: {
          selectedClips: () => [],
          trackId: () => null,
          playhead: () => 7777,
          editable: () => true,
          hint: (m: string) => hints.push(m),
          select: () => {},
        },
      } as unknown as TimelinePanelHandle)
    : null;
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
  const tempoNow = () => timelineDoc(docs, 'main')!.tempo;
  const undos = () => timelineDocFile(docs, 'main')!.history!.undo.length;
  return { reg, docs, run, tempoNow, undos, hints };
}
const code = (p: Promise<unknown>): Promise<string | null> =>
  p.then(
    () => null,
    (e: { apiError?: { code: string } }) => e.apiError?.code ?? 'other',
  );

beforeEach(() => setTimeUnit('frames'));

describe('timeline.setTempo', () => {
  it('sets the tempo as one undo step; bpm only keeps the other fields', async () => {
    const f = fixture();
    expect(
      await f.run('timeline.setTempo', { bpm: 128, beatsPerBar: 3, offset: 480 }),
    ).toMatchObject({
      ok: true,
      file: 'main',
      tempo: { bpm: 128, beatsPerBar: 3, offset: 480 },
    });
    expect(f.undos()).toBe(1);
    await f.run('timeline.setTempo', { bpm: 174.5 });
    expect(f.tempoNow()).toEqual({ bpm: 174.5, beatsPerBar: 3, offset: 480 });
    expect(f.undos()).toBe(2);
  });
  it('bpm null (or no args) removes the tempo and leaves Beats', async () => {
    const f = fixture({ bpm: 120 });
    setTimeUnit('beats');
    await f.run('timeline.setTempo', { bpm: null });
    expect(f.tempoNow()).toBeUndefined();
    expect(getTimeUnit()).toBe('frames');
    await f.run('timeline.setTempo', { bpm: 100 });
    await f.run('timeline.setTempo');
    expect(f.tempoNow()).toBeUndefined();
  });
  it('a bad value is an invalid error naming the field; nothing applies', async () => {
    const f = fixture();
    expect(await code(f.run('timeline.setTempo', { bpm: 5 }))).toBe('invalid');
    expect(await code(f.run('timeline.setTempo', { bpm: 120, beatsPerBar: 99 }))).toBe('invalid');
    expect(f.tempoNow()).toBeUndefined();
    expect(f.undos()).toBe(0);
  });
  it('a call without bpm on a timeline without a tempo is a refusal', async () => {
    const f = fixture();
    expect(await f.run('timeline.setTempo', { offset: 10 })).toMatchObject({
      ok: false,
      reason: 'no-bpm',
    });
  });
});

describe('timeline.tempoAtPlayhead', () => {
  it('puts bar 1 beat 1 on the playhead tick (off-frame kept) or the given tick', async () => {
    const f = fixture({ bpm: 120 });
    await f.run('timeline.tempoAtPlayhead');
    expect(f.tempoNow()).toEqual({ bpm: 120, offset: 7777 });
    await f.run('timeline.tempoAtPlayhead', { tick: 24000 });
    expect(f.tempoNow()).toEqual({ bpm: 120, offset: 24000 });
    expect(f.undos()).toBe(2);
  });
  it('refuses without a tempo', async () => {
    const f = fixture();
    expect(await f.run('timeline.tempoAtPlayhead')).toMatchObject({
      ok: false,
      reason: 'no-tempo',
    });
  });
  it('without a panel it needs a tick', async () => {
    const f = fixture({ bpm: 120 }, false);
    expect(await code(f.run('timeline.tempoAtPlayhead', { name: 'main' }))).toBe('invalid');
    await f.run('timeline.tempoAtPlayhead', { name: 'main', tick: 100 });
    expect(f.tempoNow()?.offset).toBe(100);
  });
});

describe('timeline.setTimeUnit', () => {
  it('switches the unit, toggles, and Beats needs a tempo', async () => {
    const f = fixture({ bpm: 120 });
    expect(await f.run('timeline.setTimeUnit', { unit: 'beats' })).toMatchObject({
      ok: true,
      unit: 'beats',
    });
    expect(timeUnitFor({ tempo: { bpm: 120 }, tickResolution: TR })).toBe('beats');
    expect(snapTargetFor({ tempo: { bpm: 120 }, tickResolution: TR }, 1000).unit).toBe('beats');
    await f.run('timeline.setTimeUnit', { unit: 'toggle' });
    expect(getTimeUnit()).toBe('frames');
    const g = fixture();
    expect(await g.run('timeline.setTimeUnit', { unit: 'beats' })).toMatchObject({
      ok: false,
      reason: 'no-tempo',
    });
    expect(getTimeUnit()).toBe('frames');
  });
  it('a timeline without a tempo never snaps to beats, even when Beats was picked', () => {
    setTimeUnit('beats');
    expect(timeUnitFor({ tickResolution: TR })).toBe('frames');
    expect(snapTargetFor({ tickResolution: TR }, 1000)).toEqual({
      unit: 'frames',
      ticksPerFrame: 1000,
    });
  });
});

describe('keymap', () => {
  it('binds the unit toggle and Beat 1 at the playhead in the Timeline scope', () => {
    const rows = KEYMAP.filter(
      (k) => k.command.startsWith('timeline.') && /tempo|TimeUnit/i.test(k.command),
    );
    expect(rows.map((r) => [r.key, r.command, r.scope])).toEqual([
      ['Mod+B', 'timeline.setTimeUnit', 'timeline'],
      ['Mod+Shift+B', 'timeline.tempoAtPlayhead', 'timeline'],
    ]);
  });
});
