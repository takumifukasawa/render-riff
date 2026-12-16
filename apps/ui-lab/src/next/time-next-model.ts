import type { TimeUnit } from '@render-riff/riff-ui';
/**
 * UL2d: the pure part of the time inputs (TimeNext.tsx), after Tweeq's InputTime (paper Figure 14,
 * 1c). A time is a whole number of frames (>= 0) at a frame rate; it is shown as a timecode
 * HH:MM:SS:FF (SMPTE, non-drop) or as frames ("855F"). Dragging on one unit's segment changes that
 * unit: with carry the change is that unit's length in frames (59 s + 1 s = 1 min 0 s); without
 * carry (Q) only that unit's digits change and wrap within its range.
 */

export type FrameRate = 24 | 30 | 60;
export const FRAME_RATES: readonly FrameRate[] = [24, 30, 60];

export type TimeValue = { frames: number; fps: FrameRate };
export type TimeUnits = { hour: number; minute: number; second: number; frame: number };
export type TimeDisplay = 'smpte' | 'frames';

/** The units in timecode order (largest first). */
export const TIME_UNITS: readonly TimeUnit[] = ['hour', 'minute', 'second', 'frame'];

const whole = (frames: number) => Math.max(0, Math.round(frames));

/** The length of one unit in frames. */
export function unitFrames(unit: TimeUnit, fps: number): number {
  switch (unit) {
    case 'hour':
      return 3600 * fps;
    case 'minute':
      return 60 * fps;
    case 'second':
      return fps;
    case 'frame':
      return 1;
  }
}

/** How many values a unit's digits take before they carry (hours do not carry: Infinity). */
export function unitRange(unit: TimeUnit, fps: number): number {
  switch (unit) {
    case 'hour':
      return Infinity;
    case 'minute':
    case 'second':
      return 60;
    case 'frame':
      return fps;
  }
}

export function toUnits(frames: number, fps: number): TimeUnits {
  const f = whole(frames);
  return {
    hour: Math.floor(f / (3600 * fps)),
    minute: Math.floor(f / (60 * fps)) % 60,
    second: Math.floor(f / fps) % 60,
    frame: f % fps,
  };
}

export const fromUnits = (u: TimeUnits, fps: number): number =>
  whole(u.hour * 3600 * fps + u.minute * 60 * fps + u.second * fps + u.frame);

const pad2 = (n: number) => String(n).padStart(2, '0');

/** The four segments of a timecode, two digits each (hours may grow). */
export const timecodeSegments = (frames: number, fps: number): string[] => {
  const u = toUnits(frames, fps);
  return TIME_UNITS.map((k) => pad2(u[k]));
};

export const formatTimecode = (frames: number, fps: number): string =>
  timecodeSegments(frames, fps).join(':');

export const formatFrames = (frames: number): string => `${whole(frames)}F`;

export const formatTime = (frames: number, fps: number, display: TimeDisplay): string =>
  display === 'smpte' ? formatTimecode(frames, fps) : formatFrames(frames);

/**
 * A typed time, or null: "01:02:03:04", "2:03:04" or "3:04" (segments fill from the right:
 * FF, SS:FF, MM:SS:FF), "855" or "855f" (frames), "1.5s" (seconds). A frame segment past the rate
 * carries (01:30 at 24 fps = 2 s 6 f).
 */
export function parseTime(text: string, fps: number): number | null {
  const t = text.trim().toLowerCase();
  if (t === '') return null;
  let m = /^(\d+)\s*f?$/.exec(t);
  if (m) return whole(Number(m[1]));
  m = /^(\d+(?:\.\d+)?)\s*s$/.exec(t);
  if (m) return whole(Number(m[1]) * fps);
  if (!/^\d+(?::\d+){1,3}$/.test(t)) return null;
  const parts = t.split(':').map(Number);
  const units = TIME_UNITS.slice(TIME_UNITS.length - parts.length);
  return whole(parts.reduce((sum, n, i) => sum + n * unitFrames(units[i]!, fps), 0));
}

/**
 * Change one unit by `delta` steps. carry: add `delta` of that unit's length (clamped at 0).
 * No carry: only that unit's digits change, wrapping within the unit's range (hours clamp at 0).
 */
export function shiftUnit(
  frames: number,
  fps: number,
  unit: TimeUnit,
  delta: number,
  carry: boolean,
): number {
  if (carry) return whole(frames + delta * unitFrames(unit, fps));
  const u = toUnits(frames, fps);
  const range = unitRange(unit, fps);
  const next = u[unit] + delta;
  u[unit] = range === Infinity ? Math.max(0, next) : ((next % range) + range) % range;
  return fromUnits(u, fps);
}

/** The same time at another frame rate (rounded to its nearest frame). */
export const retime = (t: TimeValue, fps: FrameRate): TimeValue => ({
  fps,
  frames: whole((t.frames * fps) / t.fps),
});

/** Horizontal px per step of a unit at x1 (a dragged timecode digit). */
export const UNIT_STEP_PX = 6;

/** The index of the centre nearest to x (the segment a press outside the digits picks). */
export function nearestIndex(x: number, centres: readonly number[]): number {
  let best = -1;
  let dist = Infinity;
  centres.forEach((c, i) => {
    const d = Math.abs(c - x);
    if (d < dist) {
      dist = d;
      best = i;
    }
  });
  return best;
}

/** A clock hand's angle for a unit, in turns (0 = 12 o'clock, 0.5 = 6 o'clock): hours go round in
 * 12, minutes and seconds in 60, frames in one second. The larger units move smoothly with the
 * smaller ones, like a clock. */
export function handTurns(frames: number, fps: number, unit: TimeUnit): number {
  const f = whole(frames);
  const of = (len: number, range: number) => (f / len / range) % 1;
  switch (unit) {
    case 'hour':
      return of(3600 * fps, 12);
    case 'minute':
      return of(60 * fps, 60);
    case 'second':
      return of(fps, 60);
    case 'frame':
      return (f % fps) / fps;
  }
}
