import { bytesSource, openClip, readClipFrame } from '@render-riff/frame-format';
import { describe, expect, it } from 'vitest';
import { createFakeClock, advanceFakeClock } from './testing/fake-clock';
import { framePayload } from './testing/fake-link';
import {
  type OpenedClip,
  createClipRecorder,
  startClipRecorder,
  pushClipRecorder,
  stopClipRecorder,
  statusClipRecorder,
  isRecordingClipRecorder,
} from './recorder';
import type { ForwardedFrame } from './session';

function frame(id: number): ForwardedFrame {
  return {
    frameId: id,
    arkit: id / 30,
    payload: framePayload(id, 1000),
    receivedAt: 5000 + id,
    clockOffsetMs: null,
  };
}

function memoryDisk(opts: { gate?: () => Promise<void>; failAfter?: number } = {}) {
  const chunks: Uint8Array[] = [];
  let writes = 0;
  const clip: OpenedClip = {
    write: async (b) => {
      if (opts.failAfter !== undefined && writes >= opts.failAfter) throw new Error('disk full');
      await opts.gate?.();
      writes++;
      chunks.push(b.slice());
    },
    close: () => Promise.resolve(),
  };
  const bytes = () => {
    const out = new Uint8Array(chunks.reduce((a, c) => a + c.length, 0));
    let p = 0;
    for (const c of chunks) {
      out.set(c, p);
      p += c.length;
    }
    return out;
  };
  return { clip, bytes };
}

function rig(disk: ReturnType<typeof memoryDisk>, maxQueuedBytes?: number) {
  const clock = createFakeClock();
  let changes = 0;
  const rec = createClipRecorder({
    open: () => Promise.resolve(disk.clip),
    newFileName: () => 'a.rrclip',
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    maxQueuedBytes,
    onChange: () => void changes++,
  });
  return { clock, rec, changes: () => changes };
}

describe('ClipRecorder', () => {
  it('records frames and finishes with a readable index', async () => {
    const disk = memoryDisk();
    const { rec, clock } = rig(disk);
    startClipRecorder(rec, 60);
    for (let i = 1; i <= 5; i++) pushClipRecorder(rec, frame(i));
    clock.t += 1500;
    const st = await stopClipRecorder(rec);
    expect(st).toMatchObject({
      active: false,
      file: 'a.rrclip',
      frames: 5,
      droppedToDisk: 0,
      error: null,
    });
    expect(st.elapsedMs).toBe(1500);
    const clip = await openClip(bytesSource(disk.bytes()));
    expect(clip.recovered).toBe(false);
    expect(clip.entries.map((e) => e.frameId)).toEqual([1, 2, 3, 4, 5]);
    expect(clip.entries[0]!.receivedAt).toBe(5001);
    expect((await readClipFrame(clip, 0)).payload).toEqual(framePayload(1, 1000));
  });

  it('ignores frames when not recording and rejects a second start', async () => {
    const disk = memoryDisk();
    const { rec } = rig(disk);
    pushClipRecorder(rec, frame(1));
    startClipRecorder(rec);
    expect(() => startClipRecorder(rec)).toThrow(/already/);
    await stopClipRecorder(rec);
    pushClipRecorder(rec, frame(2));
    expect(statusClipRecorder(rec).frames).toBe(0);
    expect(statusClipRecorder(rec).active).toBe(false);
  });

  it('stops by itself after maxSeconds', async () => {
    const disk = memoryDisk();
    const { rec, clock, changes } = rig(disk);
    startClipRecorder(rec, 2);
    pushClipRecorder(rec, frame(1));
    await advanceFakeClock(clock, 1999);
    expect(isRecordingClipRecorder(rec)).toBe(true);
    await advanceFakeClock(clock, 2);
    expect(isRecordingClipRecorder(rec)).toBe(false);
    expect(changes()).toBeGreaterThan(0);
    expect((await openClip(bytesSource(disk.bytes()))).count).toBe(1);
  });

  it('a slow disk does not block push(); excess frames are counted as dropped', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const disk = memoryDisk({ gate: () => gate });
    const size = framePayload(1).length + 8;
    const { rec } = rig(disk, size * 3);
    startClipRecorder(rec);
    const t0 = performance.now();
    for (let i = 1; i <= 20; i++) pushClipRecorder(rec, frame(i)); // synchronous, disk is stuck
    expect(performance.now() - t0).toBeLessThan(100);
    const mid = statusClipRecorder(rec);
    expect(mid.droppedToDisk).toBe(17);
    expect(mid.frames).toBe(0);
    release();
    const st = await stopClipRecorder(rec);
    expect(st.frames).toBe(3);
    expect(st.droppedToDisk).toBe(17);
    expect((await openClip(bytesSource(disk.bytes()))).entries.map((e) => e.frameId)).toEqual([
      1, 2, 3,
    ]);
  });

  it('a write error stops writing and is reported, push stays safe', async () => {
    const disk = memoryDisk({ failAfter: 2 }); // header + first frame ok
    const { rec } = rig(disk);
    startClipRecorder(rec);
    pushClipRecorder(rec, frame(1));
    pushClipRecorder(rec, frame(2));
    const st = await stopClipRecorder(rec);
    expect(st.error).toBe('disk full');
    expect(st.frames).toBe(1);
    expect(() => pushClipRecorder(rec, frame(3))).not.toThrow();
  });

  it('validates maxSeconds', () => {
    const { rec } = rig(memoryDisk());
    expect(() => startClipRecorder(rec, 0)).toThrow();
    expect(() => startClipRecorder(rec, 100000)).toThrow();
  });
});
