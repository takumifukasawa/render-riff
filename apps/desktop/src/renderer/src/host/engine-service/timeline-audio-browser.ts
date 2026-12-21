/**
 * CA4 (decision 0037 §3.1, §3.10, §3.12): the audio clock over the page's real Web Audio. The one
 * `AudioContext` is made at the first timeline with audio (its decode starts on bind); bytes come
 * over `rr-audio:` (the URL carries the file's mtime: a changed file is fetched and decoded again);
 * background mode uses `sinkId: {type: 'none'}`; the A/V offset follows the Play settings.
 */
import { audioUrl as rrAudioUrl, type AudioSnapshot } from '../../../../shared/audio-files';
import type { OutputAudioApi } from '../../../../shared/preload-api';
import {
  createTimelineAudio,
  setTimelineAudioOffset,
  type AudioBufferLike,
  type AudioContextLike,
  type TimelineAudio,
} from './timeline-audio';

/** Null without Web Audio (tests, a page without `AudioContext`): every clock stays accumulated. */
export function createBrowserTimelineAudio(
  api: OutputAudioApi | undefined,
  warn: (message: string) => void,
  /** F6-4: the URL of an audio file (with its mtime); default the app's `rr-audio:` scheme. */
  audioUrl: (file: string, mtimeMs: number) => string = rrAudioUrl,
): TimelineAudio | null {
  if (typeof AudioContext === 'undefined') return null;
  // file -> URL with its mtime (one string per file and change: no allocation per frame)
  let urls: Map<string, string> | null = null;
  const extra = new Map<string, string>();
  const takeFiles = (s: AudioSnapshot) => {
    urls = new Map(s.files.map((f) => [f.file, audioUrl(f.file, f.mtimeMs)]));
  };
  if (api) {
    api.files().then(takeFiles, (e: unknown) => {
      warn(`[timeline] the audio file list could not be read (${String(e)})`);
      urls = new Map();
    });
    api.onFiles(takeFiles);
  } else urls = new Map();
  const a = createTimelineAudio({
    createContext: (background) =>
      new AudioContext({
        latencyHint: 'interactive',
        ...(background ? { sinkId: { type: 'none' } } : {}),
      } as AudioContextOptions) as unknown as AudioContextLike,
    now: () => performance.now(),
    fetchBytes: async (url) => {
      const r = await fetch(url);
      if (r.status === 404) throw new Error('file missing');
      if (!r.ok) throw new Error(`cannot read the file (${r.status} ${await r.text()})`);
      return r.arrayBuffer();
    },
    decode: (ctx, bytes) =>
      (ctx as unknown as AudioContext).decodeAudioData(bytes) as Promise<AudioBufferLike>,
    urlOf: (file) => {
      if (!urls) return null;
      const u = urls.get(file);
      if (u !== undefined) return u;
      // not in the list: fetched anyway (the scheme answers "file missing")
      let x = extra.get(file);
      if (x === undefined) extra.set(file, (x = audioUrl(file, 0)));
      return x;
    },
    background: api?.background ?? false,
    warn,
  });
  if (api) {
    api.avOffsetMs().then(
      (ms) => setTimelineAudioOffset(a, ms),
      () => {},
    );
    api.onAvOffsetMs((ms) => setTimelineAudioOffset(a, ms));
  }
  return a;
}
