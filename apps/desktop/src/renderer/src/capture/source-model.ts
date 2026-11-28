/**
 * The input source as plain data (U08, decision 0013 addendum "user try-out": playback is part of
 * the input, not a global transport). One model behind the Source panel (`SourcePanel.tsx`), the
 * header's source chip and the Assets panel's recording list. Pure: vitest `source-model.test.ts`.
 *
 * Source = what feeds the frames: the iPhone live link, a recorded clip (played in the capture
 * utility through the same frame port; live frames are not forwarded meanwhile) or none.
 */
import type { CaptureStatus, PlaybackStatus, RecordingInfo } from '../../../shared/capture';
import { formatElapsed } from './controls-model';

export type SourceKind = 'live' | 'clip' | 'none';

export const SOURCE_KINDS: readonly SourceKind[] = ['live', 'clip', 'none'];

export const SOURCE_LABELS: Record<SourceKind, string> = {
  live: 'iPhone live',
  clip: 'Recorded clip',
  none: 'None',
};

/** The source the status says is feeding: a playing / paused clip, else the link if any, else none. */
export function sourceOf(s: CaptureStatus | null): SourceKind {
  if (!s) return 'none';
  if (s.playback?.active) return 'clip';
  return s.state === 'idle' ? 'none' : 'live';
}

/** One step of a source switch (run in order by the panel against `window.api.capture`). */
export type SourceStep =
  | { op: 'stopPlayback' }
  | { op: 'connect' }
  | { op: 'disconnect' }
  | { op: 'play'; file: string; loop: boolean };

/**
 * The steps that switch to source `to` from status `s`. Live: stop a clip, connect the default USB
 * link when there is none (decision 0006: never Wi-Fi by itself). Clip: play `clip` (the selected
 * one, else the newest) unless it already plays. None: stop a clip and drop the link. Null when
 * there is no clip to play (the panel says so).
 */
export function sourceSteps(
  to: SourceKind,
  s: CaptureStatus | null,
  clip: { file: string | null; loop: boolean },
): SourceStep[] | null {
  const playing = s?.playback?.active === true;
  const linked = s !== null && s.state !== 'idle';
  if (to === 'live') {
    const steps: SourceStep[] = playing ? [{ op: 'stopPlayback' }] : [];
    if (!linked) steps.push({ op: 'connect' });
    return steps;
  }
  if (to === 'none') {
    const steps: SourceStep[] = playing ? [{ op: 'stopPlayback' }] : [];
    if (linked) steps.push({ op: 'disconnect' });
    return steps;
  }
  if (playing) return [];
  if (!clip.file) return null;
  return [{ op: 'play', file: clip.file, loop: clip.loop }];
}

/** The clip to play: `selected` while it is still listed, else the newest (the list is newest first). */
export function pickClip(list: readonly RecordingInfo[], selected: string | null): string | null {
  if (selected && list.some((c) => c.file === selected)) return selected;
  return list[0]?.file ?? null;
}

/** Play / Pause / Stop of the playing clip (the old header transport's state). */
export type PlaybackControls = {
  state: 'stopped' | 'playing' | 'paused';
  /** Play starts the chosen clip, or resumes a paused one. */
  canPlay: boolean;
  canPause: boolean;
  canStop: boolean;
};

export function playbackControls(p: PlaybackStatus | undefined): PlaybackControls {
  if (!p?.active) return { state: 'stopped', canPlay: true, canPause: false, canStop: false };
  if (p.paused) return { state: 'paused', canPlay: true, canPause: false, canStop: true };
  return { state: 'playing', canPlay: false, canPause: true, canStop: true };
}

/**
 * Where a clip is, in ms: the shown frame's share of the clip's duration (frames are evenly spread
 * enough for a position readout). Without the clip's info: 30 fps.
 */
export function clipPositionMs(p: PlaybackStatus, clip: RecordingInfo | undefined): number {
  const i = Math.max(0, p.index);
  if (clip && p.count > 1) return (clip.durationMs * i) / (p.count - 1);
  return (i * 1000) / 30;
}

export type SourceChip = { text: string; tone: 'idle' | 'ok' | 'warn' | 'error'; detail?: string };

/**
 * The header chip: "Source: Live", "Source: Clip ▶ 0:12" (paused: "Source: Clip paused 0:12"),
 * "Source: none". The live link's state words come with it while it is not connected.
 */
export function sourceChip(
  s: CaptureStatus | null,
  recordings: readonly RecordingInfo[],
): SourceChip {
  const kind = sourceOf(s);
  if (kind === 'clip' && s?.playback) {
    const p = s.playback;
    const clip = recordings.find((c) => c.file === p.file);
    const at = formatElapsed(clipPositionMs(p, clip));
    return {
      text: `Source: Clip ${p.paused ? 'paused' : '▶'} ${at}`,
      tone: 'ok',
      ...(p.file ? { detail: p.file } : {}),
    };
  }
  if (kind === 'live' && s) {
    if (s.state === 'connected')
      return { text: 'Source: Live', tone: s.lastError ? 'error' : 'ok' };
    return { text: `Source: Live (${s.state})`, tone: s.lastError ? 'error' : 'warn' };
  }
  return { text: 'Source: none', tone: 'idle' };
}

/** "0:05 / 0:12 · 150/360 · loop 2" for the panel's position readout; "stopped" without a clip. */
export function playbackText(
  p: PlaybackStatus | undefined,
  recordings: readonly RecordingInfo[],
): string {
  if (!p?.active) return 'stopped';
  const clip = recordings.find((c) => c.file === p.file);
  const at = formatElapsed(clipPositionMs(p, clip));
  const total = clip ? ` / ${formatElapsed(clip.durationMs)}` : '';
  const frame = `${Math.max(0, p.index) + 1}/${p.count}`;
  return `${p.paused ? 'paused' : 'playing'} ${at}${total} · ${frame}${p.loop ? ` · loop ${p.loops + 1}` : ''}`;
}
