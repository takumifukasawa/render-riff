import { describe, expect, it, vi } from 'vitest';
import {
  captureOutputFrame,
  captureSize,
  tapCaptureService,
  type CaptureCanvas,
  type CaptureViewState,
  type OutputCaptureSources,
} from './output/capture';

function fake(o: { seq?: number | null; scene?: CaptureViewState } = {}) {
  const taps = new Set<{ target: string; cb: (c: CaptureCanvas | null) => void }>();
  const timers: (() => void)[] = [];
  let seq = o.seq ?? null;
  const reads: { width: number; height: number }[] = [];
  const src: OutputCaptureSources = {
    appliedSeq: () => seq,
    onFrame: (target, cb) => {
      const t = { target, cb };
      taps.add(t);
      return () => void taps.delete(t);
    },
    sceneView: () => o.scene ?? 'open',
    readback: async (_c, size) => {
      reads.push(size);
      return new Uint8Array(size.width * size.height * 4).fill(9);
    },
    setTimeout: (fn) => {
      timers.push(fn);
      return timers.length;
    },
    clearTimeout: () => {},
  };
  const canvas = { width: 40, height: 20 } as CaptureCanvas;
  return {
    src,
    reads,
    taps,
    setSeq: (s: number) => void (seq = s),
    /** One rendered frame of `target`. */
    frame: (target: 'game' | 'scene' = 'game', c: CaptureCanvas | null = canvas) => {
      for (const t of [...taps]) if (t.target === target) t.cb(c);
    },
    fireTimeout: () => timers.forEach((f) => f()),
  };
}

describe('captureSize (AI04)', () => {
  it('keeps the frame, takes both, or derives one side from the aspect', () => {
    const f = { width: 1600, height: 900 };
    expect(captureSize(f)).toEqual(f);
    expect(captureSize(f, 320, 100)).toEqual({ width: 320, height: 100 });
    expect(captureSize(f, 320)).toEqual({ width: 320, height: 180 });
    expect(captureSize(f, undefined, 90)).toEqual({ width: 160, height: 90 });
    expect(captureSize(f, 99_999)).toMatchObject({ width: 8192 });
  });
});

describe('captureOutputFrame (AI04)', () => {
  it('no afterSeq: reads the next frame of the target view, then removes its tap', async () => {
    const f = fake({ seq: 4 });
    const p = captureOutputFrame(f.src, { target: 'game', width: 20, pixels: true, waitMs: 100 });
    expect(f.taps.size).toBe(1);
    f.frame('scene'); // another view: ignored
    expect(f.reads).toEqual([]);
    f.frame('game');
    const r = await p;
    expect(r).toMatchObject({ width: 20, height: 10, seq: 4 });
    expect(r.rgba).toHaveLength(20 * 10 * 4);
    expect(f.taps.size).toBe(0); // nothing per frame once done
  });

  it('afterSeq not applied yet: waits for the apply, then one more frame', async () => {
    const f = fake({ seq: 2 });
    let got: unknown = null;
    void captureOutputFrame(f.src, { target: 'game', afterSeq: 5, pixels: true, waitMs: 100 }).then(
      (r) => (got = r),
    );
    f.frame();
    f.frame();
    f.setSeq(5); // applied between frames
    f.frame(); // this frame may have started before: it only arms
    await Promise.resolve();
    expect(f.reads).toEqual([]);
    f.frame(); // started after the apply
    await vi.waitFor(() => expect(got).toMatchObject({ seq: 5 }));
    expect(f.reads).toHaveLength(1);
  });

  it('afterSeq already applied: the next frame is taken', async () => {
    const f = fake({ seq: 9 });
    const p = captureOutputFrame(f.src, { target: 'game', afterSeq: 5, pixels: true, waitMs: 100 });
    f.frame();
    expect((await p).seq).toBe(9);
  });

  it('pixels false only waits (editorWindow + afterSeq)', async () => {
    const f = fake({ seq: 1 });
    const p = captureOutputFrame(f.src, {
      target: 'game',
      afterSeq: 1,
      pixels: false,
      waitMs: 100,
    });
    f.frame();
    expect(await p).toEqual({ width: 40, height: 20, seq: 1, rgba: null });
    expect(f.reads).toEqual([]);
  });

  it('a frame without a picture is skipped', async () => {
    const f = fake();
    const p = captureOutputFrame(f.src, { target: 'game', pixels: true, waitMs: 100 });
    f.frame('game', null);
    expect(f.taps.size).toBe(1);
    f.frame();
    expect((await p).seq).toBeNull();
  });

  it('times out with code timeout (and removes its tap)', async () => {
    const f = fake({ seq: 1 });
    const p = captureOutputFrame(f.src, { target: 'game', afterSeq: 3, pixels: true, waitMs: 100 });
    f.frame();
    f.fireTimeout();
    await expect(p).rejects.toMatchObject({
      apiError: { code: 'timeout', data: { afterSeq: 3, appliedSeq: 1 } },
    });
    expect(f.taps.size).toBe(0);
    f.frame(); // late frames do nothing
  });

  it('scene: refused with disabled when the Scene view tab or the stage-3 view is closed', async () => {
    await expect(
      captureOutputFrame(fake({ scene: 'tabClosed' }).src, {
        target: 'scene',
        pixels: true,
        waitMs: 1,
      }),
    ).rejects.toMatchObject({
      apiError: { code: 'disabled', data: { reason: 'sceneViewClosed' } },
    });
    const f = fake({ scene: 'stage3Closed' });
    await expect(
      captureOutputFrame(f.src, { target: 'scene', pixels: true, waitMs: 1 }),
    ).rejects.toMatchObject({ apiError: { code: 'disabled', data: { reason: 'stage3Closed' } } });
    expect(f.taps.size).toBe(0);
  });

  it('scene open: reads the scene view frame', async () => {
    const f = fake({ seq: 0 });
    const p = captureOutputFrame(f.src, { target: 'scene', pixels: true, waitMs: 100 });
    f.frame('game');
    f.frame('scene');
    expect((await p).width).toBe(40);
  });
});

describe('afterSeq across an editor reload (R703, C2)', () => {
  const OLD = 10 * 16_777_216 + 57;
  const NEW = 20 * 16_777_216;
  it('an afterSeq of the old session fails at once once the new document is shown', async () => {
    const f = fake({ seq: NEW + 1 });
    await expect(
      captureOutputFrame(f.src, { target: 'game', afterSeq: OLD }),
    ).rejects.toMatchObject({ apiError: { code: 'invalid', data: { reason: 'staleSeq' } } });
    expect(f.taps.size).toBe(0);
  });

  it('fails when the reload lands while waiting', async () => {
    const f = fake({ seq: OLD - 1 });
    const p = captureOutputFrame(f.src, { target: 'game', afterSeq: OLD });
    f.setSeq(NEW + 1);
    f.frame();
    await expect(p).rejects.toMatchObject({ apiError: { data: { reason: 'staleSeq' } } });
    expect(f.taps.size).toBe(0);
  });

  it('a new-session afterSeq is not satisfied by the old mirror', async () => {
    const f = fake({ seq: OLD });
    const p = captureOutputFrame(f.src, { target: 'game', afterSeq: NEW + 1 });
    f.frame();
    f.frame();
    f.setSeq(NEW + 1);
    f.frame(); // armed by this one
    f.frame();
    await expect(p).resolves.toMatchObject({ seq: NEW + 1 });
  });
});

describe('capture without an engine service (R703, C9)', () => {
  it('fails at once with noOutput instead of waiting waitMs', async () => {
    const f = fake({ seq: 1 });
    f.src.onFrame = (t, cb) => tapCaptureService(null, t, cb);
    await expect(captureOutputFrame(f.src, { target: 'game' })).rejects.toMatchObject({
      apiError: { code: 'noOutput', data: { reason: 'noEngineService' } },
    });
  });
});
