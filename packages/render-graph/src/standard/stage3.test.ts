import {
  PASS_SLOTS,
  type CaptureTextures,
  type FrameContext,
  type FrameTargets,
  type Pass,
} from '@render-riff/gpu-pass';
import { describe, expect, it } from 'vitest';
import { RenderGraph } from '../graph';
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
    const g = new RenderGraph<{ id: string }>({ device });
    g.declare({ kind: 'texture', name: 'scene' });
    g.declare({ kind: 'texture', name: 'depth', format: 'depth32float' });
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
    g.add(clearPass({ color: 'scene', depth: 'depth' }));
    g.add(
      stage3Pass(legacy, {
        color: 'scene',
        depth: 'depth',
        inputs: (c) => ({ cam: { hasCapture: true, id: c.view.camera.id }, cameraBuffer, capture }),
      }),
    );
    const enc = fakeEncoder();
    g.execute(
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
    expect(g.toJSON().passes.map((p) => [p.name, p.queue])).toEqual([
      ['clear', 'opaque'],
      ['background', 'background'],
    ]);
  });
});
