import { describe, expect, it } from 'vitest';
import {
  applyDocOps,
  createTimelineAsset,
  validateTimeline,
  type DocOp,
  type TimelineAsset,
} from '@render-riff/timeline';
import {
  audioName,
  audioOffset,
  audioOffsetFramesOps,
  audioOffsetOps,
  audioVolume,
  audioVolumeOps,
  setAudioOps,
} from './audio-ops';

const base = (): TimelineAsset => createTimelineAsset(240);
const withAudio = (a: object): TimelineAsset => ({ ...base(), audio: a as never });

describe('audio ops', () => {
  it('sets, replaces (keeping offset and volume) and removes', () => {
    expect(setAudioOps(base(), 'audio/a.wav')).toEqual([
      { op: 'set', path: ['audio'], value: { file: 'audio/a.wav' } },
    ]);
    const a = withAudio({ file: 'audio/a.wav', offset: -30, volume: 0.5 });
    expect(setAudioOps(a, 'audio/b.wav')).toEqual([
      { op: 'set', path: ['audio'], value: { file: 'audio/b.wav', offset: -30, volume: 0.5 } },
    ]);
    expect(setAudioOps(a, 'audio/a.wav')).toEqual([]);
    expect(setAudioOps(a, null)).toEqual([{ op: 'remove', path: ['audio'] }]);
    expect(setAudioOps(base(), null)).toEqual([]);
  });

  it('offset: whole ticks, negative allowed, 0 leaves the key out, needs audio', () => {
    expect(audioOffsetOps(base(), 12)).toEqual([]);
    const a = withAudio({ file: 'audio/a.wav' });
    expect(audioOffsetOps(a, 12.4)).toEqual([
      { op: 'set', path: ['audio'], value: { file: 'audio/a.wav', offset: 12 } },
    ]);
    expect(audioOffsetOps(a, -7)).toEqual([
      { op: 'set', path: ['audio'], value: { file: 'audio/a.wav', offset: -7 } },
    ]);
    expect(audioOffsetOps(withAudio({ file: 'audio/a.wav', offset: 5 }), 0)).toEqual([
      { op: 'set', path: ['audio'], value: { file: 'audio/a.wav' } },
    ]);
    expect(audioOffsetOps(a, 0)).toEqual([]);
    expect(audioOffsetOps(a, NaN)).toEqual([]);
    expect(audioOffsetFramesOps(a, 2, 4)).toEqual(audioOffsetOps(a, 8));
    expect(audioOffset(withAudio({ file: 'audio/a.wav', offset: 5 }))).toBe(5);
    expect(audioOffset(base())).toBe(0);
  });

  it('volume: clamped to 0..1, 1 leaves the key out', () => {
    const a = withAudio({ file: 'audio/a.wav' });
    expect(audioVolumeOps(a, 0.25)).toEqual([
      { op: 'set', path: ['audio'], value: { file: 'audio/a.wav', volume: 0.25 } },
    ]);
    expect(audioVolumeOps(a, 7)).toEqual([]);
    expect(audioVolumeOps(a, -3)).toEqual([
      { op: 'set', path: ['audio'], value: { file: 'audio/a.wav', volume: 0 } },
    ]);
    expect(audioVolumeOps(withAudio({ file: 'audio/a.wav', volume: 0.5 }), 1)).toEqual([
      { op: 'set', path: ['audio'], value: { file: 'audio/a.wav' } },
    ]);
    expect(audioVolume(a)).toBe(1);
    expect(audioVolume(withAudio({ file: 'audio/a.wav', volume: 0.5 }))).toBe(0.5);
  });

  it('every op result validates as a timeline file', () => {
    let doc = base();
    const run = (ops: DocOp[]) => {
      const r = applyDocOps(doc, ops);
      expect(r.ok).toBe(true);
      if (r.ok) doc = r.doc as TimelineAsset;
      expect(validateTimeline(JSON.parse(JSON.stringify(doc))).ok).toBe(true);
    };
    run(setAudioOps(doc, 'audio/a.wav'));
    run(audioOffsetOps(doc, -120));
    run(audioVolumeOps(doc, 0.4));
    run(setAudioOps(doc, 'audio/sub/b.flac'));
    expect(doc.audio).toEqual({ file: 'audio/sub/b.flac', offset: -120, volume: 0.4 });
    run(setAudioOps(doc, null));
    expect(doc.audio).toBeUndefined();
  });

  it('the label is the file name', () => {
    expect(audioName('audio/sub/kick.wav')).toBe('kick.wav');
  });
});
