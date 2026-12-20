import { describe, expect, it } from 'vitest';
import { createTimelineAsset } from '@render-riff/timeline';
import {
  audioDropPlan,
  audioRowStatus,
  dragOffset,
  type AudioRowStatusInput,
} from './audio-row-model';
import { beatSnap, frameSnap } from './view-model-time';

const ok: AudioRowStatusInput = {
  file: 'audio/kick.wav',
  listed: true,
  exists: true,
  peaks: { state: 'ready' },
};

describe('audioRowStatus', () => {
  it('a healthy row says nothing', () => {
    expect(audioRowStatus(ok)).toEqual({ tone: 'ok', text: null, tip: 'audio/kick.wav' });
    expect(audioRowStatus({ ...ok, output: { state: 'ready' } }).tone).toBe('ok');
  });

  it('a file missing from the listing is red; before the listing it is not known', () => {
    const s = audioRowStatus({ ...ok, exists: false });
    expect(s.tone).toBe('error');
    expect(s.text).toBe('File missing');
    expect(audioRowStatus({ ...ok, listed: false, exists: false }).tone).toBe('ok');
  });

  it('a decode failure is red with its reason', () => {
    const s = audioRowStatus({ ...ok, peaks: { state: 'failed', reason: 'decode failed' } });
    expect(s).toMatchObject({ tone: 'error', text: 'decode failed' });
    expect(s.tip).toContain('kick.wav');
  });

  it('the output fallback (decode failed / suspended) is red with the reason', () => {
    const s = audioRowStatus({
      ...ok,
      output: { state: 'fallback', reason: 'audio decode failed' },
    });
    expect(s.tone).toBe('error');
    expect(s.text).toBe('Not playing: audio decode failed');
  });

  it('loading and silent are info; the output state wins over the editor decode', () => {
    expect(audioRowStatus({ ...ok, peaks: { state: 'loading' } }).text).toBe('Decoding…');
    expect(
      audioRowStatus({ ...ok, peaks: { state: 'loading' }, output: { state: 'ready' } }).text,
    ).toBeNull();
    expect(audioRowStatus({ ...ok, output: { state: 'loading' } }).tone).toBe('info');
    const s = audioRowStatus({ ...ok, output: { state: 'silent', reason: 'background mode' } });
    expect(s).toMatchObject({ tone: 'info', text: 'Silent: background mode' });
  });

  it('a missing file beats everything else', () => {
    const s = audioRowStatus({
      ...ok,
      exists: false,
      peaks: { state: 'failed', reason: 'x' },
      output: { state: 'fallback' },
    });
    expect(s.text).toBe('File missing');
  });
});

describe('audioDropPlan', () => {
  const asset = createTimelineAsset(240);
  it('an audio file sets the audio; on a timeline with audio it replaces the file only', () => {
    const p = audioDropPlan({ kind: 'audio', path: 'audio/a.wav' }, asset);
    expect(p).toEqual({
      ok: true,
      file: 'audio/a.wav',
      ops: [{ op: 'set', path: ['audio'], value: { file: 'audio/a.wav' } }],
    });
    const had = { ...asset, audio: { file: 'audio/a.wav', offset: 10 } };
    const r = audioDropPlan({ kind: 'audio', path: 'audio/b.wav' }, had);
    expect(r).toMatchObject({ ok: true, ops: [{ value: { file: 'audio/b.wav', offset: 10 } }] });
    expect(audioDropPlan({ kind: 'audio', path: 'audio/a.wav' }, had)).toMatchObject({
      ok: true,
      ops: [],
    });
  });

  it('refuses other kinds, paths outside audio/ and foreign drags, with a reason', () => {
    expect(audioDropPlan({ kind: 'shader', path: 'a.glsl' }, asset)).toMatchObject({ ok: false });
    expect(audioDropPlan({ kind: 'audio', path: 'x/a.wav' }, asset)).toMatchObject({ ok: false });
    expect(audioDropPlan({ reason: 'foreign' }, asset)).toEqual({ ok: false, reason: 'foreign' });
  });
});

describe('dragOffset', () => {
  it('moves by the pointer distance and snaps to frames (tpf 4)', () => {
    expect(dragOffset(0, 10, 1, frameSnap(4))).toBe(12);
    expect(dragOffset(100, -30, 2, frameSnap(4))).toBe(84);
    expect(dragOffset(0, -51, 1, frameSnap(4))).toBe(-52);
  });

  it('snaps to a quarter beat with a tempo (120 bpm, res 240: beat = 120 ticks, quarter = 30)', () => {
    const snap = beatSnap({ bpm: 120 }, 240, 4);
    expect(dragOffset(0, 41, 1, snap)).toBe(30);
    expect(dragOffset(0, 50, 1, snap)).toBe(60);
  });

  it('a zero scale leaves the offset', () => {
    expect(dragOffset(7, 100, 0, frameSnap(4))).toBe(7);
  });
});
