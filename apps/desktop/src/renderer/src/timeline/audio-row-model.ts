/**
 * The Audio row's decisions as plain functions (decision 0037 §2.2-2.5): what the row says about
 * the audio's state, what a drop of a Project panel audio file does, and where an offset drag lands.
 * The row itself (audio-row.tsx) only draws them.
 */
import type { DocOp, TimelineAsset } from '@render-riff/timeline';
import { isAudioPath } from '../../../shared/audio-files';
import type { TimelineAudioStatus } from '../host/protocol';
import { audioName, setAudioOps } from './audio-ops';
import { snapEditTick, type SnapTarget } from './view-model-time';

// ---- state ------------------------------------------------------------------------------------

/** What the row shows under the file name; `error` makes the row red (the reason is its tooltip). */
export type AudioRowStatus = {
  tone: 'ok' | 'info' | 'error';
  /** The one line under the name (null: nothing to say). */
  text: string | null;
  /** The row's tooltip (the full reason). */
  tip: string;
};

export type AudioRowStatusInput = {
  file: string;
  /** The project's audio listing has been read (before it, a missing file is not known). */
  listed: boolean;
  /** The file is in the listing. */
  exists: boolean;
  /** The editor's peaks: loading, ready, or a failure with its reason. */
  peaks: { state: 'loading' } | { state: 'ready' } | { state: 'failed'; reason: string };
  /** `timeline.state` `audio` of the director playing this timeline (absent: no director / no push yet). */
  output?: TimelineAudioStatus | undefined;
};

/** Worst first: missing file, decode failure, the output's fallback, loading, silent. */
export function audioRowStatus(i: AudioRowStatusInput): AudioRowStatus {
  const name = audioName(i.file);
  if (i.listed && !i.exists)
    return {
      tone: 'error',
      text: 'File missing',
      tip: `${i.file} is not in the project's audio/ folder`,
    };
  if (i.peaks.state === 'failed')
    return { tone: 'error', text: i.peaks.reason, tip: `${name}: ${i.peaks.reason}` };
  const o = i.output;
  if (o?.state === 'fallback') {
    const reason = o.reason ?? 'cannot play';
    return {
      tone: 'error',
      text: `Not playing: ${reason}`,
      tip: `${name}: ${reason}. The timeline runs on its own clock instead`,
    };
  }
  if (o?.state === 'loading' || (!o && i.peaks.state === 'loading'))
    return { tone: 'info', text: 'Decoding…', tip: `${name}: decoding` };
  if (o?.state === 'silent') {
    const reason = o.reason ?? 'no output device';
    return {
      tone: 'info',
      text: `Silent: ${reason}`,
      tip: `${name}: running without sound (${reason})`,
    };
  }
  return { tone: 'ok', text: null, tip: i.file };
}

// ---- drop -------------------------------------------------------------------------------------

export type AudioDropPlan =
  { ok: true; file: string; ops: DocOp[] } | { ok: false; reason: string };

/**
 * A Project panel drag onto the timeline: an audio file under `audio/` becomes (or replaces) the
 * timeline's audio; anything else is refused with a reason. `payload` is what the drag carries, or
 * `{reason}` for a drag that did not start in this window.
 */
export function audioDropPlan(
  payload: { kind: string; path: string } | { reason: string },
  asset: TimelineAsset,
): AudioDropPlan {
  if ('reason' in payload) return { ok: false, reason: payload.reason };
  if (payload.kind !== 'audio')
    return { ok: false, reason: 'only an audio file can be dropped on the timeline' };
  if (!isAudioPath(payload.path))
    return { ok: false, reason: "audio is used from the project's audio/ folder" };
  return { ok: true, file: payload.path, ops: setAudioOps(asset, payload.path) };
}

// ---- offset drag ------------------------------------------------------------------------------

/**
 * The offset (tick of the audio's second 0) after dragging the waveform `dxPx` from where it
 * started at `startOffset`; snapped to the editing snap (frames or beats, 0037 §4.4). Whole ticks.
 */
export function dragOffset(
  startOffset: number,
  dxPx: number,
  pxPerTick: number,
  snap: SnapTarget,
): number {
  if (!(pxPerTick > 0)) return startOffset;
  return Math.round(snapEditTick(startOffset + dxPx / pxPerTick, snap));
}
