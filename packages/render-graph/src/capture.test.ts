import { activeRectOf } from './dyn-res';
import { activeCrop } from './graph';
import { describe, expect, it } from 'vitest';
import {
  CAPTURE_MAX_BYTES,
  createPassRecording,
  describeComputePipeline,
  describeRenderPipeline,
  mainTarget,
  pipelineInfo,
  createSnapshotBudget,
  snapshotCandidate,
  takeSnapshotBudget,
  recordingEncoder,
  snapshotBytes,
  snapshotRefusal,
  snapshotSampleKind,
  snapshotSize,
  trackDevicePipelines,
  unpadSnapshot,
  type SnapshotCandidate,
} from './capture';
import {
  addGraphPass,
  afterSubmitGraph,
  cancelGraphCapture,
  createRenderGraph,
  declareResource,
  executeGraph,
  graphCapturePending,
  requestGraphCapture,
} from './graph';
import type { GraphPass } from './pass';
import type { ResourceDecl } from './resources';
import { fakeDevice, fakeEncoder } from './testing/fake-gpu';
import type { View } from './view';

const frame = { time: 1.5, dt: 1 / 60, frameIndex: 42 };
const silent = { warn: () => {} };

describe('snapshot size and bytes', () => {
  it('downscales to 480 rows keeping the aspect; smaller targets stay as they are', () => {
    expect(snapshotSize(1920, 1080)).toEqual({ width: 853, height: 480 });
    expect(snapshotSize(3840, 2160)).toEqual({ width: 853, height: 480 });
    expect(snapshotSize(960, 540)).toEqual({ width: 853, height: 480 });
    expect(snapshotSize(256, 144)).toEqual({ width: 256, height: 144 });
    expect(snapshotSize(1920, 1080, Infinity)).toEqual({ width: 1920, height: 1080 });
  });

  it('counts staging bytes with rows padded to 256 bytes', () => {
    // 853 * 8 = 6824 -> 6912
    expect(snapshotBytes(853, 480)).toBe(6912 * 480);
    expect(snapshotBytes(32, 2)).toBe(512);
  });

  it('unpads staging rows into tight rgba16float rows', () => {
    const w = 3;
    const padded = new Uint8Array(256 * 2);
    for (let i = 0; i < w * 8; i++) {
      padded[i] = i + 1;
      padded[256 + i] = 100 + i;
    }
    const tight = new Uint8Array(unpadSnapshot(padded.buffer, w, 2));
    expect(tight.length).toBe(w * 8 * 2);
    expect(tight[0]).toBe(1);
    expect(tight[w * 8 - 1]).toBe(w * 8);
    expect(tight[w * 8]).toBe(100);
  });
});

describe('snapshot budget (memory bound)', () => {
  const cand = (pass: string, resource: string, main: boolean, h = 1080): SnapshotCandidate =>
    snapshotCandidate({ pass, resource, srcWidth: Math.round((h * 16) / 9), srcHeight: h, main });

  it('reserves every main target first; extras take what is left, in pass order', () => {
    const per = snapshotBytes(853, 480);
    const a = cand('a', 'scene', true);
    const an = cand('a', 'gbuffer.normal', false);
    const b = cand('b', 'scene', true);
    const bn = cand('b', 'gbuffer.normal', false);
    const c = cand('c', 'graded', true);
    expect(a.bytes).toBe(per);
    const budget = createSnapshotBudget([a, an, b, bn, c], per * 4);
    const took = [a, an, b, bn, c].filter((x) => takeSnapshotBudget(budget, x));
    expect(took.map((x) => `${x.pass}/${x.resource}`)).toEqual([
      'a/scene',
      'a/gbuffer.normal',
      'b/scene',
      'c/graded',
    ]);
    expect(budget.used).toBeLessThanOrEqual(per * 4);
  });

  it('a main target of a pass that did no work gives its bytes to later extras', () => {
    const per = snapshotBytes(853, 480);
    const a = cand('a', 'scene', true);
    const b = cand('b', 'scene', true);
    const bn = cand('b', 'gbuffer.normal', false);
    const budget = createSnapshotBudget([a, b, bn], per * 2);
    expect(takeSnapshotBudget(budget, a, true)).toBe(false); // skipped: no work
    expect(takeSnapshotBudget(budget, b)).toBe(true);
    expect(takeSnapshotBudget(budget, bn)).toBe(true);
    expect(budget.used).toBe(per * 2);
  });

  it('main targets beyond the bound are refused, never over it', () => {
    const big = cand('a', 'scene', true, 4000);
    const small = cand('b', 'tiny', true, 10);
    const budget = createSnapshotBudget([big, small], snapshotBytes(18, 10) + 1);
    expect(takeSnapshotBudget(budget, big)).toBe(false);
    expect(takeSnapshotBudget(budget, small)).toBe(true);
    expect(budget.used).toBeLessThanOrEqual(budget.max);
  });

  it('the default bound holds 20+ 1080p main targets', () => {
    expect(Math.floor(CAPTURE_MAX_BYTES / snapshotBytes(853, 480))).toBeGreaterThanOrEqual(20);
  });
});

describe('main target and readable formats', () => {
  const decls = new Map<string, ResourceDecl>([
    ['scene', { kind: 'texture', name: 'scene', format: 'rgba16float' }],
    ['depth', { kind: 'texture', name: 'depth', format: 'depth32float' }],
    ['out', { kind: 'texture', name: 'out', format: 'bgra8unorm', external: true }],
    ['buf', { kind: 'buffer', name: 'buf', size: 16, usage: ['storage'] }],
    ['copy', { kind: 'texture', name: 'copy', format: 'depth32float', usage: ['copy-dst'] }],
  ]);

  it('prefers the first non-depth internal texture, then depth, else none', () => {
    expect(mainTarget({ writes: ['depth', 'scene'] }, decls)).toBe('scene');
    expect(mainTarget({ writes: ['depth'] }, decls)).toBe('depth');
    expect(mainTarget({ writes: ['out', 'buf'] }, decls)).toBeNull();
    expect(mainTarget({}, decls)).toBeNull();
  });

  it('says why a resource cannot be snapshot', () => {
    expect(snapshotRefusal(decls.get('scene'))).toBeNull();
    expect(snapshotRefusal(decls.get('out'))).toBe('external');
    expect(snapshotRefusal(decls.get('buf'))).toBe('buffer');
    expect(snapshotRefusal(decls.get('copy'))).toBe('not-sampled');
    expect(snapshotSampleKind('rgba8unorm-srgb')).toBe('float');
    expect(snapshotSampleKind('rg16float')).toBe('float');
    expect(snapshotSampleKind('depth32float')).toBe('depth');
    expect(snapshotSampleKind('r32uint')).toBeNull();
  });
});

describe('recording encoder (counters)', () => {
  it('counts render / compute passes, draws, instances, dispatches and pipelines', () => {
    const enc = fakeEncoder();
    const rec = createPassRecording();
    const colorView = {};
    const e = recordingEncoder(enc, rec, new Map([[colorView, 'scene']]));
    const rp = e.beginRenderPass({
      colorAttachments: [{ view: colorView as GPUTextureView, loadOp: 'load', storeOp: 'store' }],
    });
    const pipe = { label: 'p' } as GPURenderPipeline;
    rp.setPipeline(pipe);
    rp.draw(36, 4);
    rp.draw(3);
    rp.drawIndexed(6, 10);
    rp.drawIndirect({} as GPUBuffer, 0);
    rp.end();
    const cp = e.beginComputePass();
    cp.dispatchWorkgroups(8, 2);
    cp.dispatchWorkgroupsIndirect({} as GPUBuffer, 0);
    cp.end();
    expect(rec.counters).toMatchObject({
      renderPasses: 1,
      computePasses: 1,
      draws: 2,
      drawsIndexed: 1,
      drawsIndirect: 1,
      instances: 15,
      vertices: 36 * 4 + 3 + 60,
      dispatches: 1,
      dispatchesIndirect: 1,
      workgroups: 16,
    });
    expect([...rec.pipelines]).toEqual([pipe]);
    expect(rec.attachments).toEqual([
      { colors: [{ resource: 'scene', loadOp: 'load', storeOp: 'store' }], depth: null },
    ]);
    // the real calls still happened
    expect(enc.log.calls).toContain('draw 36x4');
    expect(enc.log.calls).toContain('dispatch 8x2x1');
  });
});

describe('pipeline descriptors', () => {
  it('summarises blend / depth / stages', () => {
    const module = { label: 'bloom.wgsl' } as GPUShaderModule;
    const info = describeRenderPipeline({
      label: 'bloom combine',
      layout: 'auto',
      vertex: { module, entryPoint: 'vs' },
      fragment: {
        module,
        entryPoint: 'fs',
        targets: [
          {
            format: 'rgba16float',
            blend: {
              color: { srcFactor: 'one', dstFactor: 'one' },
              alpha: { srcFactor: 'one', dstFactor: 'zero' },
            },
          },
        ],
      },
      depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'less' },
    });
    expect(info.targets).toEqual([
      {
        format: 'rgba16float',
        blend: { color: 'add(one, one)', alpha: 'add(one, zero)' },
        writeMask: 15,
      },
    ]);
    expect(info.depth).toEqual({ format: 'depth32float', write: false, compare: 'less' });
    expect(info.stages.map((s) => `${s.stage}:${s.module}:${s.entryPoint}`)).toEqual([
      'vertex:bloom.wgsl:vs',
      'fragment:bloom.wgsl:fs',
    ]);
    expect(
      describeComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } }).kind,
    ).toBe('compute');
  });

  it('a tracked device remembers the descriptor of each pipeline it creates', () => {
    const device = fakeDevice();
    trackDevicePipelines(device);
    trackDevicePipelines(device); // idempotent
    const module = device.createShaderModule({ label: 'm', code: '' });
    const p = device.createRenderPipeline({
      label: 'x',
      layout: 'auto',
      vertex: { module },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
    });
    expect(pipelineInfo(p).depth).toEqual({ format: 'depth32float', write: true, compare: 'less' });
    expect(pipelineInfo({ label: 'untracked' }).label).toBe('untracked');
  });
});

describe('graph frame capture', () => {
  const view: View = { name: 'game', camera: null, resolution: { width: 1920, height: 1080 } };
  const other: View = { name: 'scene', camera: null, resolution: { width: 640, height: 360 } };

  function graph() {
    const device = fakeDevice();
    const g = createRenderGraph({ device, log: silent });
    declareResource(g, { kind: 'texture', name: 'scene' });
    declareResource(g, { kind: 'texture', name: 'depth', format: 'depth32float' });
    declareResource(g, { kind: 'texture', name: 'gbuffer.normal' });
    declareResource(g, { kind: 'texture', name: 'graded' });
    declareResource(g, { kind: 'buffer', name: 'particles', size: 64, usage: ['storage'] });
    const seen: GPUCommandEncoder[] = [];
    const drawPass = (name: string, queue: string, extra: Partial<GraphPass> = {}): GraphPass => ({
      name,
      queue,
      encode: (enc, ctx) => {
        seen.push(enc);
        // attach every written texture (depth as the depth attachment)
        const tex = (extra.writes ?? []).filter((n) => n !== 'particles');
        const color = tex.filter((n) => n !== 'depth');
        const rp = enc.beginRenderPass({
          colorAttachments: color.map((n) => ({
            view: ctx.resources.texture(n).mip(0),
            loadOp: 'load' as const,
            storeOp: 'store' as const,
          })),
          ...(tex.includes('depth')
            ? { depthStencilAttachment: { view: ctx.resources.texture('depth').mip(0) } }
            : {}),
        });
        rp.draw(3, 2);
        rp.end();
      },
      ...extra,
    });
    addGraphPass(g, drawPass('tonemap', 'post', { reads: ['scene'], writes: ['graded'] }));
    // draws nothing this frame (an inactive fallback): no snapshot
    addGraphPass(g, { name: 'idle', queue: 'post', writes: ['graded'], encode: () => {} });
    addGraphPass(
      g,
      drawPass('meshes', 'opaque', {
        writes: ['scene', 'depth', 'gbuffer.normal'],
        source: { wgsl: ['mesh.ts'] },
      }),
    );
    addGraphPass(g, {
      name: 'sim',
      queue: 'transparent',
      writes: ['particles'],
      compute: (enc) => {
        const cp = enc.beginComputePass();
        cp.dispatchWorkgroups(4);
        cp.end();
      },
    });
    return { g, device, seen };
  }

  const run = (g: ReturnType<typeof graph>['g'], device: GPUDevice, views: View[]) => {
    const enc = device.createCommandEncoder();
    executeGraph(g, enc, views, frame);
    device.queue.submit([enc.finish()]);
    afterSubmitGraph(g, device.queue);
    (device.queue as unknown as { flushDone(): void }).flushDone();
    return enc;
  };

  it('T419b: reads back only the active rect of the view (256x144 at 0.5 -> 128x72)', async () => {
    const small = (activeScale?: number): View => ({
      ...view,
      resolution: { width: 256, height: 144 },
      ...(activeScale ? { activeScale } : {}),
    });
    const sizes = async (v: View) => {
      const { g, device } = graph();
      const p = requestGraphCapture(g, { view: 'game' });
      run(g, device, [v]);
      await p;
      return device.log.calls
        .filter((x) => x.startsWith('copyTextureToBuffer'))
        .map((x) => x.split(' ').pop());
    };
    const full = await sizes(small());
    expect(full.length).toBeGreaterThan(0);
    expect(new Set(full)).toEqual(new Set(['256x144']));
    const half = await sizes(small(0.5));
    expect(half.length).toBe(full.length);
    expect(new Set(half)).toEqual(new Set(['128x72']));
  });

  it('T419b: activeCrop: null for the full rect and absolute-size textures', () => {
    const size = { width: 256, height: 144 };
    const tex = { kind: 'texture', name: 't' } as const;
    expect(activeCrop(tex, size, activeRectOf(size), size)).toBeNull();
    expect(activeCrop(tex, size, activeRectOf(size, 0.5), size)).toEqual({
      width: 128,
      height: 72,
    });
    expect(
      activeCrop(
        { ...tex, size: { scale: 0.5 } },
        { width: 128, height: 72 },
        activeRectOf(size, 0.5),
        size,
      ),
    ).toEqual({ width: 64, height: 36 });
    expect(
      activeCrop(
        { ...tex, size: { width: 2048, height: 2048 } },
        { width: 2048, height: 2048 },
        activeRectOf(size, 0.5),
        size,
      ),
    ).toBeNull();
    expect(
      snapshotCandidate({
        pass: 'p',
        resource: 't',
        srcWidth: 256,
        srcHeight: 144,
        main: true,
        cropWidth: 128,
        cropHeight: 72,
      }),
    ).toMatchObject({ width: 128, height: 72 });
  });

  it('zero cost when not capturing: passes get the real encoder, nothing is snapshot', () => {
    const { g, device, seen } = graph();
    const enc = run(g, device, [view]);
    expect(seen.every((e) => e === enc)).toBe(true);
    expect(device.log.calls.some((c) => c.startsWith('copyTextureToBuffer'))).toBe(false);
    expect(graphCapturePending(g)).toBe(false);
  });

  it('records the ordered pass list, counters, resources and snapshots of one frame', async () => {
    const { g, device } = graph();
    const p = requestGraphCapture(g, {
      view: 'game',
      extraTargets: (pass) =>
        (pass.writes ?? []).includes('gbuffer.normal') ? ['gbuffer.normal', 'depth'] : [],
      source: (pass) => (pass.name === 'meshes' ? { functions: ['scene.surface'] } : undefined),
    });
    // a frame without the game view does not take the capture
    run(g, device, [other]);
    expect(graphCapturePending(g)).toBe(true);
    run(g, device, [other, view]);
    const c = await p;
    expect(c.view).toBe('game');
    expect(c.frameIndex).toBe(42);
    expect(c.renderSize).toEqual({ width: 1920, height: 1080 });
    expect(c.passes.map((x) => `${x.name}:${x.queue}:${x.phases.join('+')}`)).toEqual([
      'meshes:opaque:encode',
      'sim:transparent:compute',
      'tonemap:post:encode',
      'idle:post:encode',
    ]);
    const meshes = c.passes[0]!;
    expect(meshes.counters).toMatchObject({ renderPasses: 1, draws: 1, instances: 2 });
    expect(meshes.writes.map((w) => `${w.name} ${w.format} ${w.width}x${w.height}`)).toEqual([
      'scene rgba16float 1920x1080',
      'depth depth32float 1920x1080',
      'gbuffer.normal rgba16float 1920x1080',
    ]);
    expect(meshes.source).toEqual({ wgsl: ['mesh.ts'], functions: ['scene.surface'] });
    expect(c.passes[1]!.counters).toMatchObject({ computePasses: 1, dispatches: 1, workgroups: 4 });
    expect(c.passes[1]!.writes[0]).toEqual({ name: 'particles', kind: 'buffer', size: 64 });
    // snapshots: meshes -> scene, gbuffer.normal, depth; tonemap -> graded (no pass for `sim`)
    expect(c.snapshots.map((s) => `${s.pass}/${s.resource} ${s.width}x${s.height}`)).toEqual([
      'meshes/scene 853x480',
      'meshes/gbuffer.normal 853x480',
      'meshes/depth 853x480',
      'tonemap/graded 853x480',
    ]);
    expect(meshes.snapshots).toEqual([0, 1, 2]);
    expect(meshes.attachments[0]!.colors.map((x) => x.resource)).toEqual([
      'scene',
      'gbuffer.normal',
    ]);
    expect(c.skipped).toContainEqual({ pass: 'idle', resource: 'graded', reason: 'no-work' });
    expect(c.snapshots[0]!.data.byteLength).toBe(853 * 480 * 8);
    expect(c.bytes).toBe(4 * snapshotBytes(853, 480));
    expect(c.bytes).toBeLessThanOrEqual(c.maxBytes);
    expect(graphCapturePending(g)).toBe(false);
  });

  it('"only" snapshots one target at full size', async () => {
    const { g, device } = graph();
    const p = requestGraphCapture(g, { only: { pass: 'meshes', resource: 'gbuffer.normal' } });
    run(g, device, [view]);
    const c = await p;
    expect(c.snapshots.map((s) => `${s.pass}/${s.resource} ${s.width}x${s.height}`)).toEqual([
      'meshes/gbuffer.normal 1920x1080',
    ]);
  });

  it('RV02: a capture cancelled before its readback reads nothing back and frees the staging buffers', async () => {
    const { g, device } = graph();
    let maps = 0;
    const destroyed: string[] = [];
    const create = device.createBuffer.bind(device);
    (device as { createBuffer: GPUDevice['createBuffer'] }).createBuffer = (d) => {
      const b = create(d) as GPUBuffer & { mapAsync: () => Promise<void>; destroy: () => void };
      const map = b.mapAsync;
      b.mapAsync = ((...a: Parameters<GPUBuffer['mapAsync']>) => (maps++, map(...a))) as never;
      const destroy = b.destroy;
      b.destroy = () => (destroyed.push(String(d.label)), destroy());
      return b;
    };
    const p = requestGraphCapture(g);
    const enc = device.createCommandEncoder();
    executeGraph(g, enc, [view], frame);
    device.queue.submit([enc.finish()]);
    afterSubmitGraph(g, device.queue); // the readback waits for the GPU work
    cancelGraphCapture(g, 'timed out');
    await expect(p).rejects.toThrow('timed out');
    const before = destroyed.length;
    (device.queue as unknown as { flushDone(): void }).flushDone();
    await new Promise((r) => setTimeout(r, 0));
    expect(maps).toBe(0); // no mapAsync / copy for a rejected capture
    expect(destroyed.length).toBeGreaterThan(before); // the staged snapshots are freed
    expect(graphCapturePending(g)).toBe(false);
  });

  it('one capture at a time; cancel rejects', async () => {
    const { g } = graph();
    const p = requestGraphCapture(g);
    await expect(requestGraphCapture(g)).rejects.toThrow(/already/);
    cancelGraphCapture(g, 'gone');
    await expect(p).rejects.toThrow('gone');
    expect(graphCapturePending(g)).toBe(false);
  });
});
