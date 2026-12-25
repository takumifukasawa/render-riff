/**
 * ClipPlayer: plays a `.rrclip` back as if the frames were arriving live. Frames are handed to
 * `emit` (the service pushes them into the same FrameForwarder / MessagePort the live link
 * uses), paced by the original `timestamps.arkit` deltas. Supports loop, pause and seek.
 */
import {
  openClip,
  readClipFrame,
  clipPlaySeconds,
  clipDurationSeconds,
  type ByteSource,
  type ClipReader,
} from '@render-riff/frame-format';
import type { PlaybackStatus } from '../../shared/capture';
import type { ForwardedFrame } from './session';

export interface PlayerDeps {
  open(file: string): Promise<ByteSource & { close(): Promise<void> }>;
  emit(f: ForwardedFrame): void;
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(h: unknown): void;
  onChange?(): void;
}

const FALLBACK_FRAME_MS = 33;
export type ClipPlayer = {
  reader: ClipReader | null;
  handle: { close(): Promise<void> } | null;
  file: string | null;
  loop: boolean;
  paused: boolean;
  active: boolean;
  /** play() is between its first line and the end of opening the file. */
  opening: number;
  /** Next frame to emit. */
  next: number;
  last: number;
  loops: number;
  timer: unknown;
  /** Bumped by stop/seek/pause/play so in-flight reads are discarded. */
  token: number;
  anchorWall: number;
  /** Play-timeline seconds (clipPlaySeconds) at anchorWall. */
  anchorArkit: number;
  readonly deps: PlayerDeps;
};

export function createClipPlayer(deps: PlayerDeps): ClipPlayer {
  const self: ClipPlayer = {
    reader: null,
    handle: null,
    file: null,
    loop: false,
    paused: false,
    active: false,
    opening: 0,
    next: 0,
    last: -1,
    loops: 0,
    timer: undefined,
    token: 0,
    anchorWall: 0,
    anchorArkit: 0,
    deps,
  };
  return self;
}

/** True from the start of play() (before the file is open) until playback ends. */
export function isPlayingClipPlayer(self: ClipPlayer): boolean {
  return self.active || self.opening > 0;
}

export function statusClipPlayer(self: ClipPlayer): PlaybackStatus {
  return {
    active: self.active,
    file: self.file,
    loop: self.loop,
    paused: self.paused,
    index: self.last,
    count: self.reader?.count ?? 0,
    loops: self.loops,
  };
}

export async function playClipPlayer(
  self: ClipPlayer,
  file: string,
  loop: boolean,
): Promise<PlaybackStatus> {
  // Set before the first await: the service gates live frames on isPlaying, so none can slip
  // in between the request and the first recorded frame.
  self.opening++;
  try {
    await stopClipPlayer(self);
    return await openClipPlayer(self, file, loop, ++self.token);
  } finally {
    self.opening--;
  }
}

async function openClipPlayer(
  self: ClipPlayer,
  file: string,
  loop: boolean,
  token: number,
): Promise<PlaybackStatus> {
  const src = await self.deps.open(file);
  let reader: ClipReader;
  try {
    reader = await openClip(src);
  } catch (e) {
    await src.close().catch(() => {});
    throw e;
  }
  if (token !== self.token || reader.count === 0) {
    // Superseded, or nothing to play: release the file now (no timer would ever do it).
    await src.close().catch(() => {});
    if (token === self.token) {
      self.reader = reader;
      self.file = file;
      self.loop = loop;
      self.paused = false;
      self.active = false;
      self.next = 0;
      self.last = -1;
      self.loops = 0;
      self.deps.onChange?.();
    }
    return statusClipPlayer(self);
  }
  self.handle = src;
  self.reader = reader;
  self.file = file;
  self.loop = loop;
  self.paused = false;
  self.active = true;
  self.next = 0;
  self.last = -1;
  self.loops = 0;
  anchorClipPlayer(self);
  scheduleClipPlayer(self);
  self.deps.onChange?.();
  return statusClipPlayer(self);
}

/** Loop the running clip, or let it stop at the end of this pass. Nothing plays: no effect. */
export function setLoopClipPlayer(self: ClipPlayer, loop: boolean): void {
  if (!self.active || self.loop === loop) return;
  self.loop = loop;
  self.deps.onChange?.();
}

export function pauseClipPlayer(self: ClipPlayer, paused: boolean): void {
  if (!self.active || self.paused === paused) return;
  self.paused = paused;
  self.token++;
  cancelTimerClipPlayer(self);
  if (!paused) {
    anchorClipPlayer(self);
    scheduleClipPlayer(self);
  }
  self.deps.onChange?.();
}

/** Jump so that frame `index` is the next one played (paused: it is emitted right away). */
export async function seekClipPlayer(self: ClipPlayer, index: number): Promise<void> {
  const r = self.reader;
  if (!r || !self.active) throw new Error('nothing is playing');
  const i = Math.min(Math.max(0, Math.trunc(index)), r.count - 1);
  self.token++;
  cancelTimerClipPlayer(self);
  self.next = i;
  if (self.paused) {
    const token = self.token;
    const f = await readClipFrame(r, i);
    if (token !== self.token) return;
    emitFrameClipPlayer(self, i, f.payload);
    self.next = i + 1;
    self.deps.onChange?.();
    return;
  }
  anchorClipPlayer(self);
  scheduleClipPlayer(self);
  self.deps.onChange?.();
}

export async function stopClipPlayer(self: ClipPlayer): Promise<PlaybackStatus> {
  self.token++;
  cancelTimerClipPlayer(self);
  const h = self.handle;
  self.handle = null;
  const was = self.active;
  self.active = false;
  self.paused = false;
  if (h) await h.close().catch(() => {});
  if (was) self.deps.onChange?.();
  return statusClipPlayer(self);
}

function anchorClipPlayer(self: ClipPlayer): void {
  const e = self.reader?.entries[Math.min(self.next, (self.reader?.count ?? 1) - 1)];
  self.anchorWall = self.deps.now();
  self.anchorArkit = e
    ? clipPlaySeconds(self.reader!, Math.min(self.next, self.reader!.count - 1))
    : 0;
}

function cancelTimerClipPlayer(self: ClipPlayer): void {
  if (self.timer !== undefined) self.deps.clearTimer(self.timer);
  self.timer = undefined;
}

function scheduleClipPlayer(self: ClipPlayer): void {
  const r = self.reader;
  if (!r || !self.active || self.paused) return;
  if (self.next >= r.count) {
    finishPassClipPlayer(self);
    return;
  }
  const due = self.anchorWall + (clipPlaySeconds(r, self.next) - self.anchorArkit) * 1000;
  const delay = Math.max(0, due - self.deps.now());
  const token = self.token;
  self.timer = self.deps.setTimer(() => {
    self.timer = undefined;
    void stepClipPlayer(self, token);
  }, delay);
}

async function stepClipPlayer(self: ClipPlayer, token: number): Promise<void> {
  const r = self.reader;
  if (!r || token !== self.token) return;
  const i = self.next;
  let payload: Uint8Array;
  try {
    payload = (await readClipFrame(r, i)).payload;
  } catch (e) {
    console.warn(`[capture] playback read failed at ${i}: ${String(e)}`);
    void stopClipPlayer(self);
    return;
  }
  if (token !== self.token) return;
  emitFrameClipPlayer(self, i, payload);
  self.next = i + 1;
  scheduleClipPlayer(self);
}

function emitFrameClipPlayer(self: ClipPlayer, i: number, payload: Uint8Array): void {
  const e = self.reader!.entries[i]!;
  self.last = i;
  self.deps.emit({
    frameId: e.frameId,
    arkit: e.arkit,
    source: 'recorded',
    payload,
    receivedAt: self.deps.now(),
    clockOffsetMs: null,
  });
}

function finishPassClipPlayer(self: ClipPlayer): void {
  const r = self.reader!;
  self.loops++;
  if (!self.loop) {
    void stopClipPlayer(self);
    return;
  }
  // Next pass starts one frame interval after the last frame of this one.
  const gap = r.count > 1 ? (clipDurationSeconds(r) / (r.count - 1)) * 1000 : FALLBACK_FRAME_MS;
  self.next = 0;
  self.anchorWall = self.deps.now() + gap;
  self.anchorArkit = 0;
  self.deps.onChange?.();
  scheduleClipPlayer(self);
}
