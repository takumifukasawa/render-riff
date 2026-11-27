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

export class ClipPlayer {
  private reader: ClipReader | null = null;
  private handle: { close(): Promise<void> } | null = null;
  private file: string | null = null;
  private loop = false;
  private paused = false;
  private active = false;
  /** play() is between its first line and the end of opening the file. */
  private opening = 0;
  /** Next frame to emit. */
  private next = 0;
  private last = -1;
  private loops = 0;
  private timer: unknown;
  /** Bumped by stop/seek/pause/play so in-flight reads are discarded. */
  private token = 0;
  private anchorWall = 0;
  /** Play-timeline seconds (clipPlaySeconds) at anchorWall. */
  private anchorArkit = 0;

  constructor(private readonly deps: PlayerDeps) {}

  /** True from the start of play() (before the file is open) until playback ends. */
  get isPlaying(): boolean {
    return this.active || this.opening > 0;
  }

  status(): PlaybackStatus {
    return {
      active: this.active,
      file: this.file,
      loop: this.loop,
      paused: this.paused,
      index: this.last,
      count: this.reader?.count ?? 0,
      loops: this.loops,
    };
  }

  async play(file: string, loop: boolean): Promise<PlaybackStatus> {
    // Set before the first await: the service gates live frames on isPlaying, so none can slip
    // in between the request and the first recorded frame.
    this.opening++;
    try {
      await this.stop();
      return await this.open(file, loop, ++this.token);
    } finally {
      this.opening--;
    }
  }

  private async open(file: string, loop: boolean, token: number): Promise<PlaybackStatus> {
    const src = await this.deps.open(file);
    let reader: ClipReader;
    try {
      reader = await openClip(src);
    } catch (e) {
      await src.close().catch(() => {});
      throw e;
    }
    if (token !== this.token || reader.count === 0) {
      // Superseded, or nothing to play: release the file now (no timer would ever do it).
      await src.close().catch(() => {});
      if (token === this.token) {
        this.reader = reader;
        this.file = file;
        this.loop = loop;
        this.paused = false;
        this.active = false;
        this.next = 0;
        this.last = -1;
        this.loops = 0;
        this.deps.onChange?.();
      }
      return this.status();
    }
    this.handle = src;
    this.reader = reader;
    this.file = file;
    this.loop = loop;
    this.paused = false;
    this.active = true;
    this.next = 0;
    this.last = -1;
    this.loops = 0;
    this.anchor();
    this.schedule();
    this.deps.onChange?.();
    return this.status();
  }

  setLoop(loop: boolean): void {
    this.loop = loop;
  }

  pause(paused: boolean): void {
    if (!this.active || this.paused === paused) return;
    this.paused = paused;
    this.token++;
    this.cancelTimer();
    if (!paused) {
      this.anchor();
      this.schedule();
    }
    this.deps.onChange?.();
  }

  /** Jump so that frame `index` is the next one played (paused: it is emitted right away). */
  async seek(index: number): Promise<void> {
    const r = this.reader;
    if (!r || !this.active) throw new Error('nothing is playing');
    const i = Math.min(Math.max(0, Math.trunc(index)), r.count - 1);
    this.token++;
    this.cancelTimer();
    this.next = i;
    if (this.paused) {
      const token = this.token;
      const f = await readClipFrame(r, i);
      if (token !== this.token) return;
      this.emitFrame(i, f.payload);
      this.next = i + 1;
      this.deps.onChange?.();
      return;
    }
    this.anchor();
    this.schedule();
    this.deps.onChange?.();
  }

  async stop(): Promise<PlaybackStatus> {
    this.token++;
    this.cancelTimer();
    const h = this.handle;
    this.handle = null;
    const was = this.active;
    this.active = false;
    this.paused = false;
    if (h) await h.close().catch(() => {});
    if (was) this.deps.onChange?.();
    return this.status();
  }

  private anchor(): void {
    const e = this.reader?.entries[Math.min(this.next, (this.reader?.count ?? 1) - 1)];
    this.anchorWall = this.deps.now();
    this.anchorArkit = e
      ? clipPlaySeconds(this.reader!, Math.min(this.next, this.reader!.count - 1))
      : 0;
  }

  private cancelTimer(): void {
    if (this.timer !== undefined) this.deps.clearTimer(this.timer);
    this.timer = undefined;
  }

  private schedule(): void {
    const r = this.reader;
    if (!r || !this.active || this.paused) return;
    if (this.next >= r.count) {
      this.finishPass();
      return;
    }
    const due = this.anchorWall + (clipPlaySeconds(r, this.next) - this.anchorArkit) * 1000;
    const delay = Math.max(0, due - this.deps.now());
    const token = this.token;
    this.timer = this.deps.setTimer(() => {
      this.timer = undefined;
      void this.step(token);
    }, delay);
  }

  private async step(token: number): Promise<void> {
    const r = this.reader;
    if (!r || token !== this.token) return;
    const i = this.next;
    let payload: Uint8Array;
    try {
      payload = (await readClipFrame(r, i)).payload;
    } catch (e) {
      console.warn(`[capture] playback read failed at ${i}: ${String(e)}`);
      void this.stop();
      return;
    }
    if (token !== this.token) return;
    this.emitFrame(i, payload);
    this.next = i + 1;
    this.schedule();
  }

  private emitFrame(i: number, payload: Uint8Array): void {
    const e = this.reader!.entries[i]!;
    this.last = i;
    this.deps.emit({
      frameId: e.frameId,
      arkit: e.arkit,
      source: 'recorded',
      payload,
      receivedAt: this.deps.now(),
      clockOffsetMs: null,
    });
  }

  private finishPass(): void {
    const r = this.reader!;
    this.loops++;
    if (!this.loop) {
      void this.stop();
      return;
    }
    // Next pass starts one frame interval after the last frame of this one.
    const gap = r.count > 1 ? (clipDurationSeconds(r) / (r.count - 1)) * 1000 : FALLBACK_FRAME_MS;
    this.next = 0;
    this.anchorWall = this.deps.now() + gap;
    this.anchorArkit = 0;
    this.deps.onChange?.();
    this.schedule();
  }
}
