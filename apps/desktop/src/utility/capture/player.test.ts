import {
  createClipWriter,
  appendClipFrame,
  finishClipWriter,
  bytesSource,
  type ByteSource,
} from '@render-riff/frame-format';
import { describe, expect, it } from 'vitest';
import { ClipPlayer } from './player';
import type { ForwardedFrame } from './session';
import { FakeClock } from './testing/fake-clock';
import { framePayload } from './testing/fake-link';

/** Frames 1..n with arkit = t0 + offsets (seconds). */
async function clipBytes(arkits: number[], receivedAts?: number[]): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  const w = createClipWriter({
    write: (b) => {
      chunks.push(b.slice());
      return Promise.resolve();
    },
  });
  for (const [i, arkit] of arkits.entries()) {
    await appendClipFrame(w, framePayload(i + 1, 1000), {
      frameId: i + 1,
      arkit,
      receivedAt: receivedAts?.[i] ?? 0,
    });
  }
  await finishClipWriter(w);
  const out = new Uint8Array(chunks.reduce((a, c) => a + c.length, 0));
  let p = 0;
  for (const c of chunks) {
    out.set(c, p);
    p += c.length;
  }
  return out;
}

async function rig(arkits: number[], receivedAts?: number[]) {
  const clock = new FakeClock();
  const bytes = await clipBytes(arkits, receivedAts);
  const frames: { f: ForwardedFrame; at: number }[] = [];
  let closed = 0;
  const player = new ClipPlayer({
    open: () => {
      const src: ByteSource & { close(): Promise<void> } = {
        ...bytesSource(bytes),
        close: () => {
          closed++;
          return Promise.resolve();
        },
      };
      return Promise.resolve(src);
    },
    emit: (f) => frames.push({ f, at: clock.t }),
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  return { clock, player, frames, closed: () => closed };
}

const ids = (r: { frames: { f: ForwardedFrame }[] }) => r.frames.map((x) => x.f.frameId);

describe('ClipPlayer', () => {
  it('honours arkit timestamp deltas and marks frames as recorded', async () => {
    const r = await rig([50, 50.1, 50.3, 50.35]);
    const t0 = r.clock.t;
    await r.player.play('a.rrclip', false);
    await r.clock.advance(0);
    expect(r.frames.map((x) => x.at - t0)).toEqual([0]);
    await r.clock.advance(99);
    expect(ids(r)).toEqual([1]);
    await r.clock.advance(2);
    expect(ids(r)).toEqual([1, 2]);
    await r.clock.advance(200);
    await r.clock.advance(50);
    expect(r.frames.map((x) => Math.round(x.at - t0))).toEqual([0, 100, 300, 350]);
    expect(r.frames.every((x) => x.f.source === 'recorded')).toBe(true);
    expect(r.frames[0]!.f.payload).toEqual(framePayload(1, 1000));
    // Not looping: finished and closed.
    expect(r.player.status()).toMatchObject({ active: false, loops: 1, index: 3, count: 4 });
    expect(r.closed()).toBe(1);
  });

  it('loops: ids repeat each pass with one frame interval between passes', async () => {
    const r = await rig([0, 0.1, 0.2]);
    const t0 = r.clock.t;
    await r.player.play('a.rrclip', true);
    await r.clock.advance(1000);
    const first = ids(r).slice(0, 9);
    expect(first).toEqual([1, 2, 3, 1, 2, 3, 1, 2, 3]);
    // pass length = 0.2 s of deltas + one 100 ms interval = 300 ms
    expect(r.frames.slice(0, 7).map((x) => Math.round(x.at - t0))).toEqual([
      0, 100, 200, 300, 400, 500, 600,
    ]);
    expect(r.player.status().loops).toBeGreaterThanOrEqual(3);
    expect(r.player.status().active).toBe(true);
    await r.player.stop();
    const n = r.frames.length;
    await r.clock.advance(1000);
    expect(r.frames.length).toBe(n);
    expect(r.player.status().active).toBe(false);
    expect(r.clock.pending).toBe(0);
  });

  it('paces across a phone restart (arkit rewind / jump) by receive-time deltas', async () => {
    // frames 1-3 session A, 4-6 session B (arkit clock restarted), 7-8 after a huge arkit jump.
    const arkits = [100, 100.1, 100.2, 5, 5.1, 5.2, 9000, 9000.1];
    const recv = [0, 100, 200, 5000, 5100, 5200, 5300, 5400];
    const r = await rig(arkits, recv);
    const t0 = r.clock.t;
    await r.player.play('a.rrclip', false);
    await r.clock.advance(3000);
    // The 4.8 s receive gap is clamped to 1 s: no burst, no multi-second stall.
    expect(r.frames.map((x) => Math.round(x.at - t0))).toEqual([
      0, 100, 200, 1200, 1300, 1400, 1500, 1600,
    ]);
    expect(r.player.status().active).toBe(false);
  });

  it('loop gap stays one nominal frame interval for a clip with a restart', async () => {
    const r = await rig([100, 100.1, 5, 5.1], [0, 100, 200, 300]);
    const t0 = r.clock.t;
    await r.player.play('a.rrclip', true);
    await r.clock.advance(1000);
    expect(r.frames.slice(0, 6).map((x) => Math.round(x.at - t0))).toEqual([
      0, 100, 200, 300, 400, 500,
    ]);
    expect(ids(r).slice(0, 6)).toEqual([1, 2, 3, 4, 1, 2]);
    await r.player.stop();
  });

  it('pause stops emitting and resume continues with original spacing', async () => {
    const r = await rig([0, 0.1, 0.2, 0.3]);
    await r.player.play('a.rrclip', false);
    await r.clock.advance(150);
    expect(ids(r)).toEqual([1, 2]);
    r.player.pause(true);
    await r.clock.advance(5000);
    expect(ids(r)).toEqual([1, 2]);
    expect(r.player.status().paused).toBe(true);
    r.player.pause(false);
    const t = r.clock.t;
    // The frame that was due while paused plays right away, the rest keeps the original spacing.
    await r.clock.advance(0);
    expect(ids(r)).toEqual([1, 2, 3]);
    expect(r.frames[2]!.at - t).toBe(0);
    await r.clock.advance(100);
    expect(ids(r)).toEqual([1, 2, 3, 4]);
    expect(r.frames[3]!.at - t).toBe(100);
  });

  it('seek while playing continues from that frame; while paused emits it once', async () => {
    const r = await rig([0, 0.1, 0.2, 0.3, 0.4]);
    await r.player.play('a.rrclip', false);
    await r.clock.advance(10);
    await r.player.seek(3);
    await r.clock.advance(0);
    expect(ids(r)).toEqual([1, 4]);
    await r.clock.advance(100);
    expect(ids(r)).toEqual([1, 4, 5]);

    const p = await rig([0, 0.1, 0.2, 0.3, 0.4]);
    await p.player.play('a.rrclip', true);
    await p.clock.advance(0);
    p.player.pause(true);
    await p.player.seek(2);
    expect(ids(p)).toEqual([1, 3]);
    expect(p.player.status().index).toBe(2);
    await p.clock.advance(1000);
    expect(ids(p)).toEqual([1, 3]);
    p.player.pause(false);
    await p.clock.advance(0);
    expect(ids(p)).toEqual([1, 3, 4]);
    await p.clock.advance(100);
    expect(ids(p)).toEqual([1, 3, 4, 5]);
    await p.player.seek(99); // clamped to the last frame
    expect(p.player.status().index).toBe(4);
    await p.player.stop();
  });

  it('play() replaces the current playback and stop() releases the file', async () => {
    const r = await rig([0, 0.1]);
    await r.player.play('a.rrclip', true);
    await r.player.play('a.rrclip', true);
    expect(r.closed()).toBe(1);
    await r.player.stop();
    expect(r.closed()).toBe(2);
  });

  it('an empty clip ends immediately', async () => {
    const r = await rig([]);
    const st = await r.player.play('a.rrclip', true);
    expect(st.active).toBe(false);
    expect(r.frames.length).toBe(0);
  });

  it('an empty clip releases its file handle right away', async () => {
    const r = await rig([]);
    await r.player.play('a.rrclip', false);
    expect(r.closed()).toBe(1);
  });

  it('isPlaying is true while the file is still opening (live frames are gated before the await)', async () => {
    const clock = new FakeClock();
    const bytes = await clipBytes([0, 0.1]);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const player = new ClipPlayer({
      open: async () => {
        await gate;
        return { ...bytesSource(bytes), close: () => Promise.resolve() };
      },
      emit: () => {},
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    const p = player.play('a.rrclip', false);
    expect(player.isPlaying).toBe(true);
    release();
    await p;
    expect(player.isPlaying).toBe(true);
    await player.stop();
    expect(player.isPlaying).toBe(false);
  });

  it('isPlaying drops back to false when opening fails', async () => {
    const clock = new FakeClock();
    const player = new ClipPlayer({
      open: () => Promise.reject(new Error('nope')),
      emit: () => {},
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    await expect(player.play('a.rrclip', false)).rejects.toThrow('nope');
    expect(player.isPlaying).toBe(false);
  });
});
