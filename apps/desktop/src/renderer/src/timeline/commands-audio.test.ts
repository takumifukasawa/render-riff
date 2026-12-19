import { describe, expect, it } from 'vitest';
import { createTimelineAsset, validateTimeline, type TimelineAsset } from '@render-riff/timeline';
import { runCommandFromApi } from '../api/commands-api';
import { KEYMAP } from '../commands/keymap';
import { createCommandRegistry, findCommand, registerCommands } from '../commands/registry';
import { audioCommands } from './commands-audio';
import { timelineEditCommands } from './commands';
import type { TimelinePanelHandle } from './commands-panel';
import { applyTimelineSnapshot, createTimelineDocs, timelineDoc, timelineDocFile } from './docs';

/** CA5 (decision 0037 §8): the audio commands through commands.run. */
const TR = 24_000;

function fixture(
  audio?: TimelineAsset['audio'],
  withPanel = true,
  dirOverride?: { entity: string; component: string } | null,
) {
  const docs = createTimelineDocs({
    save: () => new Promise(() => {}),
    log: () => {},
    setTimer: () => 0,
    clearTimer: () => {},
  });
  const asset: TimelineAsset = { ...createTimelineAsset(TR * 10), ...(audio ? { audio } : {}) };
  applyTimelineSnapshot(docs, {
    seq: 1,
    timelines: [{ name: 'main', status: 'ok', timeline: asset, rev: 1 }],
  });
  const hints: string[] = [];
  const sent: { muted: boolean; director?: unknown }[] = [];
  let muted = false;
  const panel = withPanel
    ? ({
        timeline: () => 'main',
        director: () =>
          dirOverride === null ? undefined : (dirOverride ?? { entity: 'e1', component: 'c1' }),
        addKey: () => 0,
        deleteSelection: () => 0,
        frameAll: () => 0,
        clips: {
          selectedClips: () => [],
          trackId: () => null,
          playhead: () => 0,
          editable: () => true,
          hint: (m: string) => hints.push(m),
          select: () => {},
        },
      } as unknown as TimelinePanelHandle)
    : null;
  const reg = createCommandRegistry();
  registerCommands(
    reg,
    audioCommands({
      docs: () => docs,
      panel: () => panel,
      mute: {
        get: () => muted,
        send: (m, director) => {
          muted = m;
          sent.push({ muted: m, director });
        },
      },
    }),
  );
  const run = async (id: string, args?: unknown) =>
    ((await runCommandFromApi(reg, { id, args })) as { result: Record<string, unknown> }).result;
  const audioNow = () => timelineDoc(docs, 'main')!.audio;
  const undos = () => timelineDocFile(docs, 'main')!.history!.undo.length;
  return { reg, docs, run, audioNow, undos, hints, sent };
}
const code = (p: Promise<unknown>): Promise<string | null> =>
  p.then(
    () => null,
    (e: { apiError?: { code: string } }) => e.apiError?.code ?? 'other',
  );

describe('timeline.setAudio', () => {
  it('sets, replaces (keeping offset / volume) and removes, each one undo step', async () => {
    const f = fixture();
    expect(await f.run('timeline.setAudio', { file: 'audio/a.wav' })).toMatchObject({
      ok: true,
      file: 'main',
      audio: { file: 'audio/a.wav' },
    });
    await f.run('timeline.setAudioOffset', { tick: -240 });
    await f.run('timeline.setAudioVolume', { volume: 0.5 });
    await f.run('timeline.setAudio', { file: 'audio/b.flac' });
    expect(f.audioNow()).toEqual({ file: 'audio/b.flac', offset: -240, volume: 0.5 });
    expect(f.undos()).toBe(4);
    await f.run('timeline.setAudio', { file: null });
    expect(f.audioNow()).toBeUndefined();
    expect(f.undos()).toBe(5);
  });

  it('the file validates as a timeline file after every edit', async () => {
    const f = fixture();
    await f.run('timeline.setAudio', { file: 'audio/sub/a.ogg' });
    await f.run('timeline.setAudioOffset', { tick: 7 });
    const asset = timelineDoc(f.docs, 'main')!;
    expect(validateTimeline(JSON.parse(JSON.stringify(asset))).ok).toBe(true);
  });

  it('a bad path is an invalid error; nothing applies', async () => {
    const f = fixture();
    for (const file of ['a.wav', 'audio/a.txt', 'audio/../a.wav', 3]) {
      expect(await code(f.run('timeline.setAudio', { file }))).toBe('invalid');
    }
    expect(await code(f.run('timeline.setAudio', {}))).toBe('invalid');
    expect(f.audioNow()).toBeUndefined();
    expect(f.undos()).toBe(0);
  });

  it('the same file again changes nothing (no undo step)', async () => {
    const f = fixture({ file: 'audio/a.wav' });
    await f.run('timeline.setAudio', { file: 'audio/a.wav' });
    expect(f.undos()).toBe(0);
  });
});

describe('timeline.setAudioOffset / setAudioVolume', () => {
  it('need audio: a refusal with a reason and a hint', async () => {
    const f = fixture();
    expect(await f.run('timeline.setAudioOffset', { tick: 5 })).toMatchObject({
      ok: false,
      reason: 'no-audio',
    });
    expect(await f.run('timeline.setAudioVolume', { volume: 0.5 })).toMatchObject({ ok: false });
    expect(f.hints.length).toBe(2);
  });

  it('offset: whole ticks, negative allowed; 0 leaves the key out', async () => {
    const f = fixture({ file: 'audio/a.wav', offset: 100 });
    await f.run('timeline.setAudioOffset', { tick: -30 });
    expect(f.audioNow()).toEqual({ file: 'audio/a.wav', offset: -30 });
    await f.run('timeline.setAudioOffset', { tick: 0 });
    expect(f.audioNow()).toEqual({ file: 'audio/a.wav' });
    expect(await code(f.run('timeline.setAudioOffset', { tick: 1.5 }))).toBe('invalid');
    expect(await code(f.run('timeline.setAudioOffset', {}))).toBe('invalid');
  });

  it('volume: 0..1; a value outside is an invalid error', async () => {
    const f = fixture({ file: 'audio/a.wav' });
    await f.run('timeline.setAudioVolume', { volume: 0 });
    expect(f.audioNow()).toEqual({ file: 'audio/a.wav', volume: 0 });
    expect(await code(f.run('timeline.setAudioVolume', { volume: 1.5 }))).toBe('invalid');
    expect(await code(f.run('timeline.setAudioVolume', { volume: -1 }))).toBe('invalid');
    expect(f.audioNow()).toEqual({ file: 'audio/a.wav', volume: 0 });
  });
});

describe('timeline.toggleMute', () => {
  it('toggles, or sets, the engine mute of the panel director (not an undo step)', async () => {
    const f = fixture({ file: 'audio/a.wav' });
    expect(await f.run('timeline.toggleMute')).toMatchObject({ ok: true, muted: true });
    expect(await f.run('timeline.toggleMute')).toMatchObject({ ok: true, muted: false });
    expect(await f.run('timeline.toggleMute', { muted: true })).toMatchObject({ muted: true });
    expect(f.sent).toEqual([
      { muted: true, director: { entity: 'e1', component: 'c1' } },
      { muted: false, director: { entity: 'e1', component: 'c1' } },
      { muted: true, director: { entity: 'e1', component: 'c1' } },
    ]);
    expect(f.undos()).toBe(0);
  });

  it('refuses without audio', async () => {
    const f = fixture();
    expect(await f.run('timeline.toggleMute')).toMatchObject({ ok: false, reason: 'no-audio' });
    expect(f.sent).toEqual([]);
  });
});

describe('timeline.toggleMute without a director for the timeline', () => {
  it('refuses (no-director, nothing sent) when name differs from the panel timeline', async () => {
    const f = fixture({ file: 'audio/a.wav' });
    // a second timeline with audio that the panel does not show
    applyTimelineSnapshot(f.docs, {
      seq: 2,
      timelines: [
        { name: 'main', status: 'ok', timeline: timelineDoc(f.docs, 'main')!, rev: 1 },
        {
          name: 'other',
          status: 'ok',
          timeline: { ...createTimelineAsset(TR * 10), audio: { file: 'audio/b.wav' } },
          rev: 1,
        },
      ],
    });
    expect(await f.run('timeline.toggleMute', { name: 'other' })).toMatchObject({
      ok: false,
      reason: 'no-director',
    });
    expect(f.sent).toEqual([]);
  });

  it('refuses when the panel timeline has no director', async () => {
    const f = fixture({ file: 'audio/a.wav' }, true, null);
    expect(await f.run('timeline.toggleMute')).toMatchObject({ ok: false, reason: 'no-director' });
    expect(f.sent).toEqual([]);
  });
});

describe('registration', () => {
  it('the commands are part of the timeline edit commands, and Mod+Shift+M is bound in the timeline scope', () => {
    const reg = createCommandRegistry();
    registerCommands(
      reg,
      timelineEditCommands({
        docs: () => null,
        transport: () => ({}) as never,
        panel: () => null,
        focused: () => true,
      }),
    );
    for (const id of [
      'timeline.setAudio',
      'timeline.setAudioOffset',
      'timeline.setAudioVolume',
      'timeline.toggleMute',
    ])
      expect(findCommand(reg, id), id).toBeDefined();
    const row = KEYMAP.find((k) => k.command === 'timeline.toggleMute');
    expect(row).toMatchObject({ key: 'Mod+Shift+M', scope: 'timeline', windows: ['editor'] });
  });
});
