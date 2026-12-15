import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AudioSnapshot } from '../../../../shared/audio-files';
import type { OutputAudioApi } from '../../../../shared/preload-api';
import { createBrowserTimelineAudio } from './timeline-audio-browser';
import { fakeAudioContext } from './timeline-audio-fake';

/** CA4 (0037 §3.1, §3.10, §3.12): the real-Web-Audio deps of the audio clock. */

afterEach(() => vi.unstubAllGlobals());

function fakeApi(background: boolean) {
  let files: (s: AudioSnapshot) => void = () => {};
  let offset: (ms: number) => void = () => {};
  let resolveFiles: (s: AudioSnapshot) => void = () => {};
  const api: OutputAudioApi = {
    background,
    files: () => new Promise((r) => (resolveFiles = r)),
    onFiles: (cb) => {
      files = cb;
      return () => {};
    },
    avOffsetMs: () => Promise.resolve(25),
    onAvOffsetMs: (cb) => {
      offset = cb;
      return () => {};
    },
  };
  return {
    api,
    list: (s: AudioSnapshot) => resolveFiles(s),
    push: (s: AudioSnapshot) => files(s),
    offset: (ms: number) => offset(ms),
  };
}

const snap = (mtimeMs: number): AudioSnapshot => ({
  seq: 1,
  truncated: false,
  files: [{ file: 'audio/a.wav', name: 'a.wav', bytes: 10, mtimeMs }],
});

describe('createBrowserTimelineAudio', () => {
  it('null without Web Audio', () => {
    vi.stubGlobal('AudioContext', undefined);
    expect(createBrowserTimelineAudio(fakeApi(false).api, () => {})).toBeNull();
  });

  it('background: the context is made with sinkId none; the URL carries the mtime once the list is known', async () => {
    const made: unknown[] = [];
    vi.stubGlobal('AudioContext', function AudioContext(opts: unknown) {
      made.push(opts);
      return fakeAudioContext(true).ctx;
    });
    const f = fakeApi(true);
    const a = createBrowserTimelineAudio(f.api, () => {})!;
    expect(a.deps.background).toBe(true);
    expect(a.deps.urlOf('audio/a.wav')).toBeNull(); // list not known yet: loading
    f.list(snap(5));
    await Promise.resolve();
    await Promise.resolve();
    const u = a.deps.urlOf('audio/a.wav');
    expect(u).toContain('v=5');
    expect(a.deps.urlOf('audio/a.wav')).toBe(u); // the same string (cache key)
    f.push(snap(9));
    expect(a.deps.urlOf('audio/a.wav')).toContain('v=9');
    expect(a.deps.urlOf('audio/missing.wav')).toBe(a.deps.urlOf('audio/missing.wav'));
    a.deps.createContext(true);
    expect(made).toEqual([{ latencyHint: 'interactive', sinkId: { type: 'none' } }]);
    expect(a.avOffsetMs).toBe(25);
    f.offset(-40);
    expect(a.avOffsetMs).toBe(-40);
  });

  it('a missing file is refused with "file missing"', async () => {
    vi.stubGlobal('AudioContext', function AudioContext() {
      return fakeAudioContext(false).ctx;
    });
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('no', { status: 404 })));
    const a = createBrowserTimelineAudio(undefined, () => {})!;
    await expect(a.deps.fetchBytes('rr-audio://project/audio/x.wav')).rejects.toThrow(
      'file missing',
    );
  });
});
