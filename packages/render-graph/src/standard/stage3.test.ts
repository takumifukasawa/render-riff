import {
  PASS_SLOTS,
  type CaptureTextures,
  type FrameContext,
  type FrameTargets,
  type Pass,
} from '@render-riff/gpu-pass';
import { describe, expect, it } from 'vitest';
import {
  createRenderGraph,
  declareResource,
  addGraphPass,
  executeGraph,
  graphToJSON,
} from '../graph';
import { DEFAULT_QUEUES } from '../queues';
import { fakeDevice, fakeEncoder } from '../testing/fake-gpu';
import { clearPass } from './clear';
import { stage3Pass } from './stage3';

const capture = {
  hasRgb: false,
  hasDepth: false,
  frameId: null,
  version: 0,
} as unknown as CaptureTextures;

describe('stage3Pass', () => {
  it('stage-3 slots are the first default queues, in the same order', () => {
    expect(DEFAULT_QUEUES.slice(0, PASS_SLOTS.length)).toEqual([...PASS_SLOTS]);
  });

  it('runs an unchanged stage-3 Pass with graph targets and host inputs', () => {
    const device = fakeDevice();
    const g = createRenderGraph<{ id: string }>({ device });
    declareResource(g, { kind: 'texture', name: 'scene' });
    declareResource(g, { kind: 'texture', name: 'depth', format: 'depth32float' });
    const cameraBuffer = { label: 'cam' } as GPUBuffer;
    const seen: Array<{
      targets: FrameTargets;
      ctx: FrameContext<{ hasCapture: boolean; id: string }>;
    }> = [];
    const prepared: string[] = [];
    const legacy: Pass<{ hasCapture: boolean; id: string }> = {
      name: 'background',
      slot: 'background',
      prepare: (ctx) => prepared.push(ctx.cam.id),
      encode: (_e, targets, ctx) => seen.push({ targets, ctx }),
    };
    addGraphPass(g, clearPass({ color: 'scene', depth: 'depth' }));
    addGraphPass(
      g,
      stage3Pass(legacy, {
        color: 'scene',
        depth: 'depth',
        inputs: (c) => ({ cam: { hasCapture: true, id: c.view.camera.id }, cameraBuffer, capture }),
      }),
    );
    const enc = fakeEncoder();
    executeGraph(
      g,
      enc,
      [{ name: 'game', camera: { id: 'game-cam' }, resolution: { width: 640, height: 360 } }],
      { time: 1.5, dt: 0.016, frameIndex: 7 },
    );
    expect(enc.log.calls).toContain('render graph clear');
    expect(prepared).toEqual(['game-cam']);
    const { targets, ctx } = seen[0]!;
    expect(targets).toMatchObject({
      colorFormat: 'rgba16float',
      depthFormat: 'depth32float',
      width: 640,
      height: 360,
    });
    expect(ctx).toMatchObject({
      cameraBuffer,
      capture,
      time: 1.5,
      dt: 0.016,
      frameIndex: 7,
      colorFormat: 'rgba16float',
    });
    expect(graphToJSON(g).passes.map((p) => [p.name, p.queue])).toEqual([
      ['clear', 'opaque'],
      ['background', 'background'],
    ]);
  });

  it('T419b: render passes on the view targets get the active viewport; own targets do not', () => {
    const run = (activeScale?: number) => {
      const device = fakeDevice();
      const g = createRenderGraph<{ id: string }>({ device });
      declareResource(g, { kind: 'texture', name: 'scene' });
      declareResource(g, { kind: 'texture', name: 'depth', format: 'depth32float' });
      const own = { label: 'own' } as GPUTextureView;
      let got: GPUCommandEncoder | null = null;
      const legacy: Pass<{ hasCapture: boolean; id: string }> = {
        name: 'background',
        slot: 'background',
        encode: (e, targets) => {
          got = e;
          e.beginRenderPass({
            colorAttachments: [{ view: own, loadOp: 'clear', storeOp: 'store' }],
          }).end();
          e.beginRenderPass({
            colorAttachments: [{ view: targets.color, loadOp: 'load', storeOp: 'store' }],
          }).end();
        },
      };
      addGraphPass(
        g,
        stage3Pass(legacy, {
          color: 'scene',
          depth: 'depth',
          inputs: (c) => ({
            cam: { hasCapture: true, id: c.view.camera.id },
            cameraBuffer: { label: 'cam' } as GPUBuffer,
            capture,
          }),
        }),
      );
      const enc = fakeEncoder();
      const view = { name: 'game', camera: { id: 'c' }, resolution: { width: 256, height: 144 } };
      executeGraph(g, enc, [activeScale ? { ...view, activeScale } : view], {
        time: 0,
        dt: 0,
        frameIndex: 0,
      });
      return { same: got === enc, viewports: enc.log.viewports ?? [] };
    };
    // full rect: the pass gets the graph's encoder itself (unchanged)
    expect(run()).toEqual({ same: true, viewports: [] });
    // active rect: only the render pass on the view's colour target is restricted
    expect(run(0.5)).toEqual({ same: false, viewports: ['viewport 128x72', 'scissor 128x72'] });
  });

  it('runs simulate once per frame (per-step input) and the queue draw hook once per view', () => {
    const device = fakeDevice();
    const g = createRenderGraph<{ id: string }>({ device });
    declareResource(g, { kind: 'texture', name: 'scene' });
    declareResource(g, { kind: 'texture', name: 'depth', format: 'depth32float' });
    const log: string[] = [];
    const cameraOf = (id: string) => ({
      cam: { hasCapture: true },
      cameraBuffer: { label: id } as GPUBuffer,
      capture,
    });
    const lane: Pass = {
      name: 'lane',
      slot: 'transparent',
      simulate: (_e, sim) =>
        log.push(
          `sim steps=${sim.steps} dt=${sim.fixedDt} cam=${(sim.cameraBuffer as { label: string }).label}`,
        ),
      drawTransparent: (_e, _t, ctx) =>
        log.push(`draw cam=${(ctx.cameraBuffer as { label: string }).label}`),
    };
    addGraphPass(
      g,
      stage3Pass(lane, {
        color: 'scene',
        depth: 'depth',
        frameInputs: () => cameraOf('game'),
        inputs: (c) => cameraOf(c.view.camera.id),
      }),
    );
    const res = { width: 64, height: 36 };
    executeGraph(
      g,
      fakeEncoder(),
      [
        { name: 'game', camera: { id: 'game' }, resolution: res },
        { name: 'scene', camera: { id: 'scene' }, resolution: res },
      ],
      { time: 1, dt: 2 / 120, frameIndex: 0, steps: 2, fixedDt: 1 / 120 },
    );
    expect(log).toEqual([
      `sim steps=2 dt=${1 / 120} cam=game`,
      'draw cam=game',
      'draw cam=scene', // the second view draws with its own camera, without re-simulating
    ]);
  });
});
