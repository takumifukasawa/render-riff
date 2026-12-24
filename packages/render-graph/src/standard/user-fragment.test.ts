import { describe, expect, it } from 'vitest';
import { FRAGMENT_FRAME_BYTES, FRAME_FLOAT_COUNT, writeFrameUniform } from './fragment-contract';
import { createUserFragment } from './user-fragment';

interface Built {
  code: string;
}

/** A device whose pipelines build after `delay(code)` and fail when the code says FAIL. */
function stubDevice(delay: (code: string) => Promise<void> = async () => {}) {
  const built: Built[] = [];
  const device = {
    pushErrorScope: () => {},
    popErrorScope: () => Promise.resolve(null),
    createShaderModule: (d: { code: string }) => ({
      code: d.code,
      getCompilationInfo: async () => ({
        messages: d.code.includes('FAIL')
          ? [{ type: 'error', message: 'boom', lineNum: 3, linePos: 1, offset: 0, length: 1 }]
          : [],
      }),
    }),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createSampler: () => ({}),
    createTexture: () => ({ createView: () => ({}) }),
    createRenderPipelineAsync: async (d: { fragment: { module: { code: string } } }) => {
      await delay(d.fragment.module.code);
      built.push({ code: d.fragment.module.code });
      return { code: d.fragment.module.code } as unknown as GPURenderPipeline;
    },
  } as unknown as GPUDevice;
  return { device, built };
}

const make = (device: GPUDevice) =>
  createUserFragment({
    label: 't',
    device: () => device,
    acquire: () => Promise.resolve(device),
    now: () => 0,
  });

describe('user fragment pipelines (T409)', () => {
  it('applies at the frame boundary; nothing is current before', async () => {
    const { device } = stubDevice();
    const f = make(device);
    f.supersede(1);
    const done = f.apply('A', 1);
    await new Promise((r) => setTimeout(r, 0));
    expect(f.current(device)).toBeNull();
    f.swap();
    const r = await done;
    expect(r.status).toBe('applied');
    expect(r.timings.firstFrameAt).not.toBeNull();
    expect((f.current(device) as unknown as { code: string }).code).toBe('A');
    expect(f.revision()).toBe(1);
  });

  it('a failing edit reports the message and keeps the last good pipeline', async () => {
    const { device } = stubDevice();
    const f = make(device);
    f.supersede(1);
    const first = f.apply('GOOD', 1);
    await new Promise((r) => setTimeout(r, 0));
    f.swap();
    await first;
    f.supersede(2);
    const bad = await f.apply('FAIL', 2);
    expect(bad.status).toBe('failed');
    expect(bad.messages[0]!.lineNum).toBe(3);
    f.swap();
    expect((f.current(device) as unknown as { code: string }).code).toBe('GOOD');
    expect(f.revision()).toBe(1);
  });

  it('an older build finishing late never replaces a newer revision', async () => {
    let releaseOld: () => void = () => {};
    const { device } = stubDevice((code) =>
      code === 'OLD' ? new Promise<void>((r) => (releaseOld = r)) : Promise.resolve(),
    );
    const f = make(device);
    f.supersede(1);
    const old = f.apply('OLD', 1);
    f.supersede(2);
    const next = f.apply('NEW', 2);
    await new Promise((r) => setTimeout(r, 0));
    f.swap();
    expect((await next).status).toBe('applied');
    releaseOld();
    expect((await old).status).toBe('stale');
    f.swap();
    expect((f.current(device) as unknown as { code: string }).code).toBe('NEW');
  });

  it('a revision superseded before it compiled resolves stale', async () => {
    const { device } = stubDevice();
    const f = make(device);
    f.supersede(1);
    f.supersede(2);
    expect((await f.apply('X', 1)).status).toBe('stale');
  });
});

describe('frame uniform (fragment contract)', () => {
  it('lays out resolution, time, audio, midi, params at the std140 offsets', () => {
    expect(FRAME_FLOAT_COUNT * 4).toBe(FRAGMENT_FRAME_BYTES);
    const out = new Float32Array(FRAME_FLOAT_COUNT);
    writeFrameUniform(out, {
      width: 640,
      height: 360,
      time: 2.5,
      dt: 0.016,
      params: [0.1, 0.2],
      inputs: { midi: () => [0.5], audio: () => [0.25] },
    });
    expect(out[0]).toBe(640);
    expect(out[1]).toBe(360);
    expect(out[2]).toBe(2.5);
    expect(out[4]).toBe(0.25); // audioPacked @16
    expect(out[12]).toBe(0.5); // midiPacked @48
    expect(out[28]).toBeCloseTo(0.1, 6); // paramsPacked @112
    expect(out[29]).toBeCloseTo(0.2, 6);
    expect(out[30]).toBe(0);
    // no timeline: timelineTime @176 / timelineDeltaTime @180 = time / dt
    expect(out[44]).toBe(2.5);
    expect(out[45]).toBeCloseTo(0.016, 6);
    // T419R2: rrSceneActive @184; absent = 0 (the whole texture)
    expect([out[46], out[47]]).toEqual([0, 0]);
    writeFrameUniform(out, {
      width: 1,
      height: 1,
      time: 0,
      dt: 0,
      params: [],
      sceneActive: { width: 320, height: 180 },
    });
    expect([out[46], out[47]]).toEqual([320, 180]);
  });

  it('TL09: timelineTime / timelineDeltaTime come from the timeline clock when given', () => {
    const out = new Float32Array(FRAME_FLOAT_COUNT);
    writeFrameUniform(out, {
      width: 1,
      height: 1,
      time: 2.5,
      dt: 0.016,
      params: [],
      timeline: { time: 90, dt: 0.5 },
    });
    expect([out[2], out[3]]).toEqual([2.5, Math.fround(0.016)]);
    expect([out[44], out[45]]).toEqual([90, 0.5]);
  });
});

describe('user fragment pipelines during device loss (R401)', () => {
  /** A host whose device can be lost: device() is null, acquire() still hands out the old one. */
  function lossyHost() {
    const a = stubDevice();
    let current: GPUDevice | null = a.device;
    const f = createUserFragment({
      label: 't',
      device: () => current,
      acquire: () => Promise.resolve(a.device),
      now: () => 0,
    });
    return { f, a, lose: () => (current = null), restore: (d: GPUDevice) => (current = d) };
  }

  it('an apply while the device is lost fails clearly and builds nothing on the dead device', async () => {
    const h = lossyHost();
    h.lose();
    h.f.supersede(1);
    const r = await h.f.apply('A', 1);
    expect(r.status).toBe('failed');
    expect(r.pipelineError?.message).toMatch(/recovering/);
    expect(h.a.built).toHaveLength(0);
  });

  it('a build that finishes after the loss is not staged', async () => {
    let release: () => void = () => {};
    const a = stubDevice(() => new Promise<void>((r) => (release = r)));
    let current: GPUDevice | null = a.device;
    const f = createUserFragment({
      label: 't',
      device: () => current,
      acquire: () => Promise.resolve(a.device),
      now: () => 0,
    });
    f.supersede(1);
    const done = f.apply('A', 1);
    await new Promise((r) => setTimeout(r, 0));
    current = null;
    release();
    const r = await done;
    expect(r.status).toBe('failed');
    expect(r.pipelineError?.message).toMatch(/recovering/);
  });

  it('a pipeline staged on a device lost before the swap is never reported applied', async () => {
    const h = lossyHost();
    h.f.supersede(1);
    const done = h.f.apply('A', 1);
    await new Promise((r) => setTimeout(r, 0));
    const b = stubDevice();
    h.restore(b.device); // the old device died before the frame boundary
    h.f.swap();
    const r = await done;
    expect(r.status).toBe('failed');
    expect(h.f.current(b.device)).toBeNull();
  });

  it('RD1 L1: a restore superseded before its frame never hands out the old device pipeline', async () => {
    const a = stubDevice();
    let acquired = a.device;
    const f = createUserFragment({
      label: 't',
      device: () => acquired,
      acquire: () => Promise.resolve(acquired),
      now: () => 0,
    });
    const settle = () => new Promise((r) => setTimeout(r, 0));
    f.supersede(1);
    const first = f.apply('OLD', 1);
    await settle();
    f.swap();
    await first;
    const b = stubDevice();
    acquired = b.device; // recovered: the last good text is built again on the new device
    f.supersede(2);
    const restore = f.apply('OLD', 2);
    await settle();
    f.supersede(3); // a newer edit before the next frame boundary
    expect((await restore).status).toBe('stale');
    expect(f.current(b.device)).toBeNull();
    const next = f.apply('NEW', 3);
    await settle();
    f.swap();
    expect((await next).status).toBe('applied');
    expect((f.current(b.device) as unknown as { code: string }).code).toBe('NEW');
    expect(f.current(a.device)).toBeNull();
  });
});
