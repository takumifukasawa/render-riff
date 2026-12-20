/**
 * CA2 (decision 0037 §2.1): the project's `audio/` folder. Main lists and watches it
 * (main/audio-files.ts, main/audio-ipc.ts) and serves the bytes over `rr-audio:`; the editor lists
 * them (Project panel, audio picker) and copies files in from the OS (`importFiles`).
 * Plain data + functions.
 */

export const AUDIO_SCHEME = 'rr-audio';
/** The project folder the audio files live in (relative to the project root). */
export const AUDIO_DIR = 'audio';
/** Listed and served formats. wav / flac / ogg are recommended: mp3 / m4a add encoder delay. */
export const AUDIO_EXTENSIONS = ['.wav', '.flac', '.ogg', '.mp3', '.m4a'] as const;
/** The tip the Project panel and the MCP text give. */
export const AUDIO_FORMAT_ADVICE =
  'wav, flac and ogg are recommended: mp3 and m4a (AAC) add an encoder delay of tens of ms that differs by encoder, so the sound drifts from the beat grid';
/** At most this many files are listed (a runaway folder must not stall main). */
export const MAX_AUDIO_FILES = 500;
/** Deepest sub-folder level of `audio/` that is listed (`audio/a/b.wav` = 1). */
export const MAX_AUDIO_DEPTH = 4;
/** A file larger than this is neither served nor imported (a decoded 20 min stereo track is ~400 MB). */
export const MAX_AUDIO_BYTES = 512 * 1024 * 1024;
/** One import takes at most this many files. */
export const MAX_AUDIO_IMPORT = 50;

export type AudioFileEntry = {
  /** Project-relative, `/` separators, always under `audio/` (what `TimelineAudio.file` holds). */
  file: string;
  name: string;
  bytes: number;
  mtimeMs: number;
};

export type AudioSnapshot = {
  /** Grows with every change; a snapshot older than the one held is dropped. */
  seq: number;
  files: AudioFileEntry[];
  /** A cap (files / depth) cut the listing short. */
  truncated: boolean;
};

export type AudioImportResult =
  | {
      ok: true;
      imported: { from: string; file: string }[];
      skipped: { from: string; reason: string }[];
    }
  | { ok: false; reason: string };

/** True when `name` ends in one of the audio extensions (case-insensitive). */
export function hasAudioExtension(name: string): boolean {
  const lower = name.toLowerCase();
  return AUDIO_EXTENSIONS.some((x) => lower.endsWith(x) && lower.length > x.length);
}

/** True for a project-relative path `audio/<...>.<ext>` with plain segments (no `..`, no `\`). */
export function isAudioPath(path: unknown): path is string {
  if (typeof path !== 'string' || path.length > 1024) return false;
  if (path.includes('\\') || path.includes('\0')) return false;
  const segs = path.split('/');
  if (segs.length < 2 || segs[0] !== AUDIO_DIR) return false;
  if (segs.some((s) => s === '' || s === '.' || s === '..')) return false;
  return hasAudioExtension(segs[segs.length - 1]!);
}

/** `rr-audio://project/audio/<path>?v=<mtime>`: `v` only changes the URL when the file changed. */
export function audioUrl(file: string, mtimeMs = 0): string {
  const path = file.split('/').map(encodeURIComponent).join('/');
  return `${AUDIO_SCHEME}://project/${path}?v=${Math.floor(mtimeMs)}`;
}

/** The content type of a served file by extension. */
export function audioMime(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.flac')) return 'audio/flac';
  if (lower.endsWith('.ogg')) return 'audio/ogg';
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.m4a')) return 'audio/mp4';
  return 'application/octet-stream';
}
