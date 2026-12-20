import { describe, expect, it } from 'vitest';
import type { CaptureStatus, PlaybackStatus, RecordingInfo } from '../../../shared/capture';
import {
  clipPositionMs,
  pickClip,
  playbackControls,
  playbackText,
  sourceChip,
  sourceOf,
  sourceSteps,
} from './source-model';

const status = (o: Partial<CaptureStatus> = {}): CaptureStatus =>
  ({
    state: 'idle',
    target: null,
    link: null,
    endpoint: null,
    lastError: null,
    device: null,
    stats: { fps: 0 },
    ...o,
  }) as CaptureStatus;

const playback = (o: Partial<PlaybackStatus> = {}): PlaybackStatus => ({
  active: true,
  file: 'b.rrclip',
  loop: true,
  paused: false,
  index: 59,
  count: 121,
  loops: 0,
  ...o,
});

const clip = (file: string, durationMs = 4000): RecordingInfo => ({
  file,
  bytes: 1,
  frames: 121,
  durationMs,
  modifiedAt: 0,
  recovered: false,
});

const CLIPS = [clip('b.rrclip', 12_000), clip('a.rrclip')]; // newest first

describe('source (U08): what feeds the frames', () => {
  it('a playing or paused clip wins, else the link, else none', () => {
    expect(sourceOf(null)).toBe('none');
    expect(sourceOf(status())).toBe('none');
    expect(sourceOf(status({ state: 'connecting' }))).toBe('live');
    expect(sourceOf(status({ state: 'connected' }))).toBe('live');
    expect(sourceOf(status({ state: 'connected', playback: playback() }))).toBe('clip');
    expect(sourceOf(status({ playback: playback({ paused: true }) }))).toBe('clip');
    expect(sourceOf(status({ playback: playback({ active: false }) }))).toBe('none');
  });

  it('switch steps: live stops a clip and connects USB only when unlinked', () => {
    const clipOn = { file: 'a.rrclip', loop: true };
    expect(sourceSteps('live', status(), clipOn)).toEqual([{ op: 'connect' }]);
    expect(sourceSteps('live', status({ state: 'connected' }), clipOn)).toEqual([]);
    expect(
      sourceSteps('live', status({ state: 'connected', playback: playback() }), clipOn),
    ).toEqual([{ op: 'stopPlayback' }]);
    expect(sourceSteps('live', status({ playback: playback() }), clipOn)).toEqual([
      { op: 'stopPlayback' },
      { op: 'connect' },
    ]);
  });

  it('switch steps: clip plays the chosen file (null when there is none); none stops and unlinks', () => {
    expect(sourceSteps('clip', status(), { file: 'a.rrclip', loop: false })).toEqual([
      { op: 'play', file: 'a.rrclip', loop: false },
    ]);
    expect(sourceSteps('clip', status(), { file: null, loop: true })).toBeNull();
    expect(
      sourceSteps('clip', status({ playback: playback() }), { file: null, loop: true }),
    ).toEqual([]);
    expect(sourceSteps('none', status(), { file: null, loop: true })).toEqual([]);
    expect(
      sourceSteps('none', status({ state: 'connected', playback: playback() }), {
        file: null,
        loop: true,
      }),
    ).toEqual([{ op: 'stopPlayback' }, { op: 'disconnect' }]);
  });

  it('the clip to play: the selection while listed, else the newest', () => {
    expect(pickClip(CLIPS, null)).toBe('b.rrclip');
    expect(pickClip(CLIPS, 'a.rrclip')).toBe('a.rrclip');
    expect(pickClip(CLIPS, 'gone.rrclip')).toBe('b.rrclip');
    expect(pickClip([], null)).toBeNull();
  });

  it('play / pause / stop enabled per state (the old header transport)', () => {
    expect(playbackControls(undefined)).toEqual({
      state: 'stopped',
      canPlay: true,
      canPause: false,
      canStop: false,
    });
    expect(playbackControls(playback())).toEqual({
      state: 'playing',
      canPlay: false,
      canPause: true,
      canStop: true,
    });
    expect(playbackControls(playback({ paused: true }))).toEqual({
      state: 'paused',
      canPlay: true,
      canPause: false,
      canStop: true,
    });
  });

  it('position: the frame share of the clip duration (30 fps without the clip info)', () => {
    expect(clipPositionMs(playback(), CLIPS[0])).toBe((12_000 * 59) / 120);
    expect(clipPositionMs(playback({ index: -1 }), CLIPS[0])).toBe(0);
    expect(clipPositionMs(playback({ index: 30 }), undefined)).toBe(1000);
  });

  it('header chip: Source: Live / Clip ▶ m:ss / Clip paused m:ss / none', () => {
    expect(sourceChip(null, [])).toEqual({ text: 'Source: none', tone: 'idle' });
    expect(sourceChip(status({ state: 'connected' }), []).text).toBe('Source: Live');
    expect(sourceChip(status({ state: 'reconnecting' }), [])).toMatchObject({
      text: 'Source: Live (reconnecting)',
      tone: 'warn',
    });
    expect(sourceChip(status({ playback: playback() }), CLIPS)).toEqual({
      text: 'Source: Clip ▶ 0:05',
      tone: 'ok',
      detail: 'b.rrclip',
    });
    expect(sourceChip(status({ playback: playback({ paused: true }) }), CLIPS).text).toBe(
      'Source: Clip paused 0:05',
    );
  });

  it('panel readout: state, position / length, frame, loop', () => {
    expect(playbackText(undefined, CLIPS)).toBe('stopped');
    expect(playbackText(playback(), CLIPS)).toBe('playing 0:05 / 0:12 · 60/121 · loop 1');
    expect(playbackText(playback({ paused: true, loop: false }), [])).toBe('paused 0:01 · 60/121');
  });
});
