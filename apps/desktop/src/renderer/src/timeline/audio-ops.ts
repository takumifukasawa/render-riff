/**
 * Audio edits as document ops (decision 0037 §1 / §2 / §8, F2 slice C): the Audio row's menu, its
 * offset drag, the Detail fields and the `timeline.setAudio*` commands build their ops here, so
 * every edit is one `set` / `remove` of the `audio` key (one undo step; the document check
 * validates the file). The stored form leaves out a default `offset` 0 and `volume` 1.
 */
import {
  DEFAULT_AUDIO_VOLUME,
  type DocOp,
  type TimelineAsset,
  type TimelineAudio,
} from '@render-riff/timeline';

/** The tooltip of the row's Mute button. */
export const MUTE_TIP = 'Mute the sound in this editor session (not saved in the file)';

export const clampVolume = (v: number): number => Math.min(1, Math.max(0, v));

/** The offset in ticks (0 when absent). */
export const audioOffset = (asset: TimelineAsset): number => asset.audio?.offset ?? 0;
/** The volume 0..1 (1 when absent). */
export const audioVolume = (asset: TimelineAsset): number =>
  asset.audio?.volume ?? DEFAULT_AUDIO_VOLUME;

function stored(a: TimelineAudio): TimelineAudio {
  return {
    file: a.file,
    ...(a.offset ? { offset: a.offset } : {}),
    ...(a.volume !== undefined && a.volume !== DEFAULT_AUDIO_VOLUME ? { volume: a.volume } : {}),
  };
}

const same = (a: TimelineAudio | undefined, b: TimelineAudio): boolean =>
  !!a &&
  a.file === b.file &&
  (a.offset ?? 0) === (b.offset ?? 0) &&
  (a.volume ?? 1) === (b.volume ?? 1);

/** Set the audio (`null`: remove it). Replacing the file keeps offset and volume. No ops when nothing changes. */
export function setAudioOps(asset: TimelineAsset, file: string | null): DocOp[] {
  if (file === null) return asset.audio ? [{ op: 'remove', path: ['audio'] }] : [];
  const value = stored({ ...(asset.audio ?? {}), file });
  return same(asset.audio, value) ? [] : [{ op: 'set', path: ['audio'], value }];
}

function edit(asset: TimelineAsset, change: Partial<TimelineAudio>): DocOp[] {
  if (!asset.audio) return [];
  const value = stored({ ...asset.audio, ...change });
  return same(asset.audio, value) ? [] : [{ op: 'set', path: ['audio'], value }];
}

/** The offset (tick of the audio's second 0; negative skips an intro), rounded to a whole tick. Needs audio. */
export function audioOffsetOps(asset: TimelineAsset, tick: number): DocOp[] {
  return Number.isFinite(tick) ? edit(asset, { offset: Math.round(tick) }) : [];
}

/** The offset typed in display frames (fractions allowed). */
export const audioOffsetFramesOps = (asset: TimelineAsset, frames: number, tpf: number): DocOp[] =>
  Number.isFinite(frames) ? audioOffsetOps(asset, frames * tpf) : [];

/** The volume, clamped to 0..1. Needs audio. */
export function audioVolumeOps(asset: TimelineAsset, volume: number): DocOp[] {
  return Number.isFinite(volume) ? edit(asset, { volume: clampVolume(volume) }) : [];
}

/** The file name of an `audio/...` path (the row's label). */
export const audioName = (file: string): string => file.slice(file.lastIndexOf('/') + 1);
