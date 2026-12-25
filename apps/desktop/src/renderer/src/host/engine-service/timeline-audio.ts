/**
 * CA4 (decision 0037 §3): the audio clock. A director whose timeline has `audio` steps its clock
 * from the output's `AudioContext` instead of the accumulated host time, and plays the file on
 * that context. Plain data + functions with everything injected (the context factory, the clock,
 * the byte fetch and the decoder: vitest drives a fake context); ./timeline.ts wires it as the
 * core's `clockSource` and calls `reconcileTimelineAudio` once per frame and after every
 * transport message.
 *
 * - Anchor (§3.2, M1): every source start (Play, resume, seek, loop restart, recovery) schedules
 *   the source at `when = currentTime + START_LEAD` playing the buffer second of `tick0`; then
 *   `T = max(tick0, tick0 + (heardTime − when) × res)`, never decreasing while playing.
 * - Hold (§3.3): while `heardTime < when` the clock evaluates `tick0` with pass `none` and dt 0;
 *   the first frame after it covers `[tick0, T]` (a start frame does not fire `[T0, T0]` at once:
 *   its marker fires when its sound is heard). `holdMs` of the run tells `timeline.state`.
 * - Stall (§3.5): a gap above `AUDIO_STALL_SEEK` is a seek to the audio's position (onSeek through
 *   `startSeeked`, no events, dt 0, one Console line); below it one pass with the real dt.
 * - Loop (§3.7): the next period's source is scheduled `LOOP_LOOKAHEAD` before the end at the
 *   exact context time of the end; an end passed unscheduled restarts like a resume.
 * - Reconciliation (§3.6): the live source follows the wanted state; a director without a playing
 *   clock (pause, Stop, Preview off, scrub, removed / disabled / renamed, `wrap: stop`) has none.
 *   A Play-time change of the file, `offset`, `duration`, `wrap` or the decoded buffer re-anchors
 *   at the current `T`; volume / mute only move the gain (5 ms ramp, no restart).
 * - Failures (§3.9): loading (a start waits up to `AUDIO_LOAD_WAIT_MS`), decode failed, file
 *   missing, longer than 20 min, the context not running or its time frozen for more than
 *   `CONTEXT_DOWN_MS` (measured: a context on a missing default device reports `running` with
 *   `currentTime` stuck at 0): the clock runs accumulated from the current `T`, one warning; when
 *   the audio can sound again the source restarts at the current `T` (no jump).
 * - Background mode (§3.12): the context uses `sinkId: {type: 'none'}`; state `silent`.
 */
import { seekTimelineClock, stepTimelineClock, type TimelineClock } from '@render-riff/timeline';
import type { TimelineAudioStatus } from '../protocol';
import {
  NO_TIMELINE_AUDIO,
  type TimelineClockSource,
  type TimelineCore,
  type TimelineDirectorRun,
} from './timeline-core';

/** Seconds between scheduling a source and its first sample (§3.2). */
export const START_LEAD = 0.01;
/** A clock gap above this (s) is a seek (§3.5). */
export const AUDIO_STALL_SEEK = 1;
/** The next loop period's source is scheduled this long (s) before the end (§3.7). */
export const LOOP_LOOKAHEAD = 0.2;
/** A start waits this long (ms) for the decode (§3.9, U6). */
export const AUDIO_LOAD_WAIT_MS = 2000;
/** A failed fetch / decode is tried again after this long (ms), not on every frame (F7). */
export const AUDIO_RETRY_MS = 5000;
/** The context not running / its time frozen this long (ms) = it cannot sound (§3.9). */
export const CONTEXT_DOWN_MS = 500;
/** Longest decoded audio (s, §3.1). */
export const MAX_AUDIO_SECONDS = 20 * 60;
/** The fade of a stopped source (s, §3.6). */
export const STOP_RAMP = 0.005;

// ---- the slice of Web Audio used (a fake in tests) ----------------------------------------------

export type AudioBufferLike = { readonly duration: number };
export type AudioParamLike = {
  value: number;
  setValueAtTime(v: number, t: number): unknown;
  linearRampToValueAtTime(v: number, t: number): unknown;
  cancelScheduledValues(t: number): unknown;
};
export type GainLike = {
  readonly gain: AudioParamLike;
  connect(dest: unknown): unknown;
  disconnect(): void;
};
export type BufferSourceLike = {
  buffer: AudioBufferLike | null;
  connect(dest: unknown): unknown;
  start(when: number, offset?: number): void;
  stop(when?: number): void;
};
export type AudioContextLike = {
  readonly currentTime: number;
  readonly outputLatency?: number;
  /** 'running' | 'suspended' | 'closed' | 'interrupted' */
  readonly state: string;
  readonly destination: unknown;
  getOutputTimestamp?(): { contextTime?: number; performanceTime?: number };
  createBufferSource(): BufferSourceLike;
  createGain(): GainLike;
  resume?(): Promise<void>;
  close?(): Promise<void>;
};

export type TimelineAudioDeps = {
  /** The one context of the page (background: `sinkId: {type: 'none'}`). Made at the first need. */
  createContext(background: boolean): AudioContextLike;
  /** `performance.now()` (ms; the clock of `getOutputTimestamp().performanceTime`). */
  now(): number;
  /** The bytes of a URL (rejects with the reason: missing file, too large...). */
  fetchBytes(url: string): Promise<ArrayBuffer>;
  decode(ctx: AudioContextLike, bytes: ArrayBuffer): Promise<AudioBufferLike>;
  /**
   * The URL of a project audio file (the same string while the file is unchanged: the cache key);
   * null while the file list is not known yet (the file counts as loading).
   */
  urlOf(file: string): string | null;
  /** Background mode (CLAUDECODE / RENDER_RIFF_BACKGROUND=1, e2e): nothing may sound. */
  background: boolean;
  warn(message: string): void;
};

type LoadEntry = {
  state: 'loading' | 'ready' | 'failed';
  buffer: AudioBufferLike | null;
  reason: string;
  /** `now()` (ms) when it failed (retry after `AUDIO_RETRY_MS`). */
  failedAt: number;
  /** The last reconciliation that wanted it (`TimelineAudio.mark`). */
  mark: number;
};

/** The file list is not known yet: the audio counts as loading (shared, never changed). */
const LIST_PENDING: LoadEntry = Object.freeze({
  state: 'loading',
  buffer: null,
  reason: '',
  failedAt: 0,
  mark: 0,
}) as LoadEntry;

/** The sources of one anchor (one gain: a stop fades them together). */
type Generation = {
  readonly gain: GainLike;
  /** Those that may still sound; `end`: the context time a source is over. */
  sources: { readonly node: BufferSourceLike; readonly end: number }[];
};

/** One director's audio. */
type DirectorAudio = {
  readonly run: TimelineDirectorRun;
  /** The clock the anchor belongs to (a new clock = a new anchor). */
  clock: TimelineClock | null;
  anchored: boolean;
  /** Context time of `tick0`'s sound (scheduled). */
  when: number;
  tick0: number;
  /** The unwrapped `T` of the last frame (ticks). */
  lin: number;
  /** Context time the last scheduled period ends (loop look-ahead; Infinity: none). */
  schedEnd: number;
  /** What the live sources were built from (a change re-anchors). */
  file: string;
  url: string;
  offset: number;
  duration: number;
  res: number;
  wrap: string;
  buffer: AudioBufferLike | null;
  gen: Generation | null;
  volume: number;
  /** The clock was playing after the last step (a resume re-anchors). */
  wasPlaying: boolean;
  /** `now()` when a start began waiting for the decode (-1: not waiting). */
  waitSince: number;
  /** The last warning given (one per state change). */
  warned: string;
};

export type TimelineAudio = {
  readonly deps: TimelineAudioDeps;
  ctx: AudioContextLike | null;
  readonly loads: Map<string, LoadEntry>;
  readonly dirs: Map<TimelineDirectorRun, DirectorAudio>;
  /** U7 (§3.10): subtracted from the heard time (ms). */
  avOffsetMs: number;
  /** The context time last seen and when it last changed (`now()` ms). */
  lastCtxTime: number;
  ctxChangedAt: number;
  /** `now()` since the context is not running (-1: running). */
  notRunningSince: number;
  /** `now()` of the last `resume()` attempt. */
  resumedAt: number;
  /** The heard time of this frame (computed once per `now()`). */
  heard: number;
  heardAt: number;
  /** The clock source to install as `core.clockSource`. */
  readonly clockSource: TimelineClockSource;
  /** Reconciliation state and callbacks (made once). */
  core: TimelineCore | null;
  mark: number;
  readonly reconcileDir: (st: DirectorAudio, run: TimelineDirectorRun) => void;
  readonly pruneLoad: (e: LoadEntry, url: string) => void;
};

export function createTimelineAudio(deps: TimelineAudioDeps): TimelineAudio {
  const a: TimelineAudio = {
    deps,
    ctx: null,
    loads: new Map(),
    dirs: new Map(),
    avOffsetMs: 0,
    lastCtxTime: -1,
    ctxChangedAt: 0,
    notRunningSince: -1,
    resumedAt: -Infinity,
    heard: 0,
    heardAt: NaN,
    clockSource: (d, dt) => stepAudioClock(a, d, dt),
    core: null,
    mark: 0,
    reconcileDir: (st, run) => reconcileDir(a, st, run),
    pruneLoad: (e, url) => {
      if (e.mark !== a.mark) a.loads.delete(url);
    },
  };
  return a;
}

/** U7: the A/V offset (ms, finite; picture shown late on the venue's chain = positive). */
export function setTimelineAudioOffset(a: TimelineAudio, ms: number): void {
  a.avOffsetMs = Number.isFinite(ms) ? ms : 0;
}

/** D4: the editor's Mute of a director (gain 0; the clock keeps running on the context). */
export function setTimelineAudioMuted(
  a: TimelineAudio,
  d: TimelineDirectorRun,
  muted: boolean,
): void {
  if (d.muted === muted) return;
  d.muted = muted; // on the run: the core keeps it while the director is away (TF1)
  const st = dirOf(a, d);
  applyGain(a, st, d);
  if (d.audio.state !== 'none') setStatus(a, st, d, d.audio.state, d.audio.reason);
}

function dirOf(a: TimelineAudio, d: TimelineDirectorRun): DirectorAudio {
  let st = a.dirs.get(d);
  if (!st) {
    st = {
      run: d,
      clock: null,
      anchored: false,
      when: 0,
      tick0: 0,
      lin: 0,
      schedEnd: Infinity,
      file: '',
      url: '',
      offset: 0,
      duration: 0,
      res: 0,
      wrap: '',
      buffer: null,
      gen: null,
      volume: 1,
      wasPlaying: false,
      waitSince: -1,
      warned: '',
    };
    a.dirs.set(d, st);
  }
  return st;
}

function context(a: TimelineAudio): AudioContextLike {
  if (!a.ctx) {
    a.ctx = a.deps.createContext(a.deps.background);
    a.lastCtxTime = -1;
    a.ctxChangedAt = a.deps.now();
  }
  return a.ctx;
}

/** Starts (once per URL) fetching + decoding a file; the entry says how far it is. */
function load(a: TimelineAudio, url: string): LoadEntry {
  let e = a.loads.get(url);
  // F7: a failure is not kept for the file's lifetime: tried again after a back-off
  if (e && !(e.state === 'failed' && a.deps.now() - e.failedAt >= AUDIO_RETRY_MS)) return e;
  const entry: LoadEntry = {
    state: 'loading',
    buffer: null,
    reason: '',
    failedAt: 0,
    mark: a.mark,
  };
  e = entry;
  a.loads.set(url, entry);
  const ctx = context(a);
  const fail = (reason: string) => {
    entry.state = 'failed';
    entry.reason = reason;
    entry.failedAt = a.deps.now();
  };
  a.deps
    .fetchBytes(url)
    .then((bytes) => a.deps.decode(ctx, bytes))
    .then(
      (buffer) => {
        if (buffer.duration > MAX_AUDIO_SECONDS)
          return fail(
            `longer than ${MAX_AUDIO_SECONDS / 60} min (${Math.round(buffer.duration / 60)} min; longer sets need streaming)`,
          );
        entry.state = 'ready';
        entry.buffer = buffer;
      },
      (err: unknown) => fail(err instanceof Error ? err.message : String(err)),
    );
  return e;
}

/**
 * The context runs and its time advances (§3.9): false once it was not `running`, or its time
 * did not move, for more than `CONTEXT_DOWN_MS`. Called once per frame with audio.
 */
function contextRuns(a: TimelineAudio, ctx: AudioContextLike, now: number): boolean {
  const t = ctx.currentTime;
  if (t !== a.lastCtxTime) {
    a.lastCtxTime = t;
    a.ctxChangedAt = now;
  }
  if (ctx.state !== 'running') {
    if (a.notRunningSince < 0) a.notRunningSince = now;
    // Chromium follows a default-device change; a suspended context is asked to run again
    if (ctx.state === 'suspended' && ctx.resume && now - a.resumedAt > 1000) {
      a.resumedAt = now;
      ctx.resume().catch(() => {});
    }
  } else a.notRunningSince = -1;
  if (a.notRunningSince >= 0 && now - a.notRunningSince > CONTEXT_DOWN_MS) return false;
  return now - a.ctxChangedAt <= CONTEXT_DOWN_MS;
}

/**
 * The context time the listener hears now (§3.2): the output timestamp moved on by the time
 * since it was taken, used only when it is set (`performanceTime > 0`, `contextTime > 0`;
 * measured: before the first output both hold stale values) and not ahead of `currentTime`;
 * else `currentTime − outputLatency`. Never ahead of `currentTime`. Plus the A/V offset: with the
 * picture shown `avOffsetMs` late, the picture shows the sound heard that much later (F1).
 */
export function heardTime(ctx: AudioContextLike, now: number, avOffsetMs = 0): number {
  const cur = ctx.currentTime;
  const ts = ctx.getOutputTimestamp?.();
  const ct = ts?.contextTime ?? 0;
  const pt = ts?.performanceTime ?? 0;
  let h = pt > 0 && ct > 0 && ct <= cur ? ct + (now - pt) / 1000 : cur - (ctx.outputLatency ?? 0);
  if (h > cur) h = cur;
  return h + avOffsetMs / 1000;
}

function setStatus(
  a: TimelineAudio,
  st: DirectorAudio,
  d: TimelineDirectorRun,
  state: TimelineAudioStatus['state'],
  reason = '',
): void {
  const cur = d.audio;
  const muted = state !== 'none' && d.muted;
  if (cur.state === state && (cur.reason ?? '') === reason && (cur.muted ?? false) === muted)
    return;
  d.audio =
    state === 'none'
      ? NO_TIMELINE_AUDIO
      : { state, ...(reason ? { reason } : {}), ...(muted ? { muted } : {}) };
  const key = `${state}:${reason}`;
  if ((state === 'fallback' || state === 'silent') && st.warned !== key) {
    st.warned = key;
    const what = d.asset?.audio?.file ?? 'audio';
    a.deps.warn(
      state === 'silent'
        ? `[timeline] ${what}: silent (${reason})`
        : `[timeline] ${what}: ${reason}; the clock runs on host time until it can sound`,
    );
  } else if (state === 'ready') st.warned = '';
}

/** Fades the live sources out (5 ms) and forgets them. */
function stopSources(a: TimelineAudio, st: DirectorAudio): void {
  st.anchored = false;
  st.schedEnd = Infinity;
  const g = st.gen;
  if (!g) return;
  st.gen = null;
  const ctx = a.ctx;
  if (!ctx) return;
  const t = ctx.currentTime;
  const p = g.gain.gain;
  p.cancelScheduledValues(t);
  p.setValueAtTime(p.value, t);
  p.linearRampToValueAtTime(0, t + STOP_RAMP);
  for (const s of g.sources) {
    try {
      s.node.stop(t + STOP_RAMP);
    } catch {
      // already stopped
    }
  }
}

/** The wanted gain as an AudioParam holds it (float32), so it compares equal once it is set. */
const gainOf = (st: DirectorAudio): number => (st.run.muted ? 0 : Math.fround(st.volume));

const volumeOf = (d: TimelineDirectorRun): number => {
  const v = d.asset?.audio?.volume;
  return typeof v === 'number' && Number.isFinite(v) ? v : 1;
};

function applyGain(a: TimelineAudio, st: DirectorAudio, d: TimelineDirectorRun): void {
  st.volume = volumeOf(d);
  const g = st.gen;
  if (!g || !a.ctx) return;
  const want = gainOf(st);
  const p = g.gain.gain;
  if (p.value === want) return;
  const t = a.ctx.currentTime;
  p.cancelScheduledValues(t);
  p.setValueAtTime(p.value, t);
  p.linearRampToValueAtTime(want, t + STOP_RAMP);
}

/**
 * Plays timeline ticks `[tickStart, …)` of the buffer from context time `ctxStart` until `ctxEnd`
 * (Infinity: to the buffer's end). Before `offset` the buffer starts later; past it nothing.
 */
function startSpan(
  ctx: AudioContextLike,
  st: DirectorAudio,
  g: Generation,
  ctxStart: number,
  tickStart: number,
  ctxEnd: number,
): void {
  const buf = st.buffer!;
  let at = ctxStart;
  let sec = (tickStart - st.offset) / st.res;
  if (sec < 0) {
    at -= sec;
    sec = 0;
  }
  if (sec >= buf.duration || at >= ctxEnd) return;
  const s = ctx.createBufferSource();
  s.buffer = buf;
  s.connect(g.gain);
  s.start(at, sec);
  if (ctxEnd !== Infinity) s.stop(ctxEnd);
  g.sources.push({ node: s, end: Math.min(ctxEnd, at + buf.duration - sec) });
}

/** A new anchor at the clock's tick: the old sources fade, new ones start at `when`. */
function anchor(
  a: TimelineAudio,
  ctx: AudioContextLike,
  st: DirectorAudio,
  d: TimelineDirectorRun,
  url: string,
): void {
  const c = d.clock!;
  stopSources(a, st);
  const audio = d.asset!.audio!;
  st.url = url;
  st.clock = c;
  st.anchored = true;
  st.when = ctx.currentTime + START_LEAD;
  st.tick0 = c.tick;
  st.lin = c.tick;
  st.file = audio.file;
  st.offset = audio.offset ?? 0;
  st.duration = c.duration;
  st.res = c.tickResolution;
  st.wrap = c.wrap;
  // a start frame is held: its pass becomes the armed `[tick0, T]` of the first heard frame
  if (c.pending) c.starting = false;
  const gain = ctx.createGain();
  gain.connect(ctx.destination);
  const g: Generation = { gain, sources: [] };
  st.gen = g;
  st.volume = volumeOf(d);
  gain.gain.value = gainOf(st);
  // the span up to the timeline's end (hold / stop: the audio is cut there; loop: the next
  // period is scheduled before it)
  const end = c.tick < c.duration ? st.when + (c.duration - c.tick) / st.res : st.when;
  startSpan(ctx, st, g, st.when, c.tick, end);
  st.schedEnd = c.wrap === 'loop' && c.duration > 0 ? end : Infinity;
}

/** The anchor no longer matches what the clock / asset want (§3.6). */
function anchorStale(st: DirectorAudio, d: TimelineDirectorRun, url: string): boolean {
  const c = d.clock!;
  const audio = d.asset!.audio!;
  return (
    !st.anchored ||
    st.clock !== c ||
    c.pending ||
    !st.wasPlaying ||
    st.url !== url ||
    st.file !== audio.file ||
    st.offset !== (audio.offset ?? 0) ||
    st.duration !== c.duration ||
    st.res !== c.tickResolution ||
    st.wrap !== c.wrap
  );
}

/** The accumulated clock (no audio, or it cannot sound). */
function accumulated(st: DirectorAudio, d: TimelineDirectorRun, dt: number): void {
  const c = d.clock!;
  d.clockKind = 'accumulated';
  d.holdMs = 0;
  stepTimelineClock(c, dt);
  st.wasPlaying = c.playing;
}

/** A frame that only evaluates the clock's tick (the hold; a wait for the decode). */
function hold(st: DirectorAudio, d: TimelineDirectorRun, holdMs: number): void {
  const c = d.clock!;
  if (c.pending) c.starting = false; // fires `[tick0, T]` when it advances
  stepTimelineClock(c, 0, { clamp: false });
  d.holdMs = holdMs;
  st.wasPlaying = c.playing;
}

/** The tick a stall seek lands on (the clock's wrap applied to the unwrapped `T`). */
function wrappedTick(c: TimelineClock, lin: number): number {
  if (c.wrap === 'loop' && c.duration > 0) return lin % c.duration;
  return lin < c.duration ? lin : c.duration;
}

/** `core.clockSource` with audio: one director's clock for one frame (`d.clock` is set). */
export function stepAudioClock(a: TimelineAudio, d: TimelineDirectorRun, dt: number): void {
  const st = dirOf(a, d);
  const c = d.clock!;
  const audio = d.asset?.audio;
  if (!audio) {
    if (st.gen) stopSources(a, st);
    setStatus(a, st, d, 'none');
    return accumulated(st, d, dt);
  }
  const ctx = context(a);
  const now = a.deps.now();
  const url = a.deps.urlOf(audio.file) ?? '';
  const entry = url ? load(a, url) : LIST_PENDING;
  if (entry.state === 'failed') {
    stopSources(a, st);
    setStatus(a, st, d, 'fallback', entry.reason);
    return accumulated(st, d, dt);
  }
  const runs = contextRuns(a, ctx, now);
  if (!runs) {
    stopSources(a, st);
    setStatus(
      a,
      st,
      d,
      'fallback',
      ctx.state === 'running'
        ? 'the audio output does not advance (no output device?)'
        : `the audio context is ${ctx.state}`,
    );
    return accumulated(st, d, dt);
  }
  if (!c.playing) {
    // paused / ended: nothing sounds; a pending seek is evaluated (dt 0)
    if (st.gen) stopSources(a, st);
    st.waitSince = -1;
    if (entry.state === 'ready')
      setStatus(
        a,
        st,
        d,
        a.deps.background ? 'silent' : 'ready',
        a.deps.background ? 'background mode' : '',
      );
    else setStatus(a, st, d, 'loading');
    d.clockKind = 'audio';
    d.holdMs = 0;
    stepTimelineClock(c, 0, { clamp: false });
    st.wasPlaying = false;
    return;
  }
  if (entry.state === 'loading') {
    stopSources(a, st);
    setStatus(a, st, d, 'loading');
    // a start (Play, seek, resume) waits at its tick up to 2 s; a running clock keeps going
    const starting = c.pending || !st.wasPlaying || st.waitSince >= 0;
    if (starting && st.waitSince < 0) st.waitSince = now;
    if (starting && now - st.waitSince < AUDIO_LOAD_WAIT_MS) {
      d.clockKind = 'audio';
      hold(st, d, 0);
      st.wasPlaying = false; // still a start when the decode ends
      return;
    }
    return accumulated(st, d, dt);
  }
  st.waitSince = -1;
  setStatus(
    a,
    st,
    d,
    a.deps.background ? 'silent' : 'ready',
    a.deps.background ? 'background mode' : '',
  );
  st.buffer = entry.buffer;
  if (anchorStale(st, d, url)) anchor(a, ctx, st, d, url);
  else applyGain(a, st, d);
  d.clockKind = 'audio';

  // one output timestamp per frame (the directors of a frame step within a millisecond)
  if (!(Math.abs(now - a.heardAt) < 1)) {
    // a context that is not running (yet) plays nothing: no extrapolation from its timestamp
    a.heard =
      ctx.state === 'running'
        ? heardTime(ctx, now, a.avOffsetMs)
        : ctx.currentTime - (ctx.outputLatency ?? 0) + a.avOffsetMs / 1000;
    a.heardAt = now;
  }
  const heard = a.heard;
  if (heard < st.when || c.pending) {
    hold(st, d, heard < st.when ? (st.when - heard) * 1000 : 0);
    st.wasPlaying = true;
    return;
  }
  d.holdMs = 0;
  const t = st.tick0 + (heard - st.when) * st.res;
  const lin = t > st.lin ? t : st.lin;
  const step = (lin - st.lin) / st.res;
  st.lin = lin;
  if (step > AUDIO_STALL_SEEK) {
    // §3.5: handled as a seek to the audio's position (onSeek, no events, dt 0)
    seekTimelineClock(c, wrappedTick(c, lin));
    stepTimelineClock(c, 0, { clamp: false });
    c.armed = false;
    d.startSeeked = true;
    a.deps.warn(`[timeline] timeline skipped ${step.toFixed(1)} s (output stalled)`);
  } else stepTimelineClock(c, step, { clamp: false });
  st.wasPlaying = c.playing;
  if (c.playing) scheduleLoop(a, ctx, st, d);
  else stopSources(a, st); // the end under hold / stop (its sources stop there anyway)
}

/** §3.7: the next loop period, `LOOP_LOOKAHEAD` before the end; an end passed unscheduled restarts. */
function scheduleLoop(
  a: TimelineAudio,
  ctx: AudioContextLike,
  st: DirectorAudio,
  d: TimelineDirectorRun,
): void {
  if (st.schedEnd === Infinity || !st.gen) return;
  const cur = ctx.currentTime;
  if (cur < st.schedEnd - LOOP_LOOKAHEAD) return;
  if (cur >= st.schedEnd) {
    // a frame gap above the look-ahead: start at the computed position like a resume
    anchor(a, ctx, st, d, st.url);
    return;
  }
  st.gen.sources = st.gen.sources.filter((s) => s.end > cur); // the finished periods
  const period = st.duration / st.res;
  startSpan(ctx, st, st.gen, st.schedEnd, 0, st.schedEnd + period);
  st.schedEnd += period;
}

/**
 * §3.6: once per frame and after every transport message. A director without a playing clock
 * (pause, Stop, Preview off, scrub, removed / disabled / renamed, `wrap: stop` ended) stops its
 * sources; volume / mute follow the asset; files the directors' timelines name start decoding
 * (on bind, Edit included). Decoded buffers no timeline names any more are dropped.
 */
export function reconcileTimelineAudio(a: TimelineAudio, core: TimelineCore): void {
  // Map.forEach with callbacks made once: no iterator / closure per frame
  a.core = core;
  a.dirs.forEach(a.reconcileDir);
  // decode on bind (also in Edit without Preview: the director's file names the audio)
  a.mark++;
  const list = core.directors;
  for (let i = 0; i < list.length; i++) {
    const d = list[i]!;
    const name = typeof d.data['timeline'] === 'string' ? d.data['timeline'] : '';
    const f = core.files.get(name);
    const audio = f?.status === 'ok' ? f.timeline.audio : d.asset?.audio;
    const url = audio ? a.deps.urlOf(audio.file) : null;
    if (url) load(a, url).mark = a.mark;
  }
  a.loads.forEach(a.pruneLoad);
  a.core = null;
}

function reconcileDir(a: TimelineAudio, st: DirectorAudio, run: TimelineDirectorRun): void {
  const core = a.core!;
  const live = core.directors.includes(run);
  const c = run.clock;
  const audio = run.asset?.audio;
  if (
    !live ||
    !(core.playing || core.preview) ||
    !c ||
    !c.playing ||
    !audio ||
    (st.anchored && (st.clock !== c || st.file !== audio.file))
  ) {
    if (st.gen) stopSources(a, st);
    st.wasPlaying = false;
    if (!live) a.dirs.delete(run);
    if (!audio && run.audio !== NO_TIMELINE_AUDIO) {
      run.audio = NO_TIMELINE_AUDIO;
      run.clockKind = 'accumulated';
    }
  } else if (st.gen) applyGain(a, st, run);
}

/** Output window gone / the service disposed: every source stops, the context closes. */
export function disposeTimelineAudio(a: TimelineAudio): void {
  for (const st of a.dirs.values()) stopSources(a, st);
  a.dirs.clear();
  a.loads.clear();
  const ctx = a.ctx;
  a.ctx = null;
  ctx?.close?.().catch(() => {});
}
