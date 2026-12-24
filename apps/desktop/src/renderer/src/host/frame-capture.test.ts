import { describe, expect, it } from 'vitest';
import { createRenderGraph, graphCapturePending } from '@render-riff/render-graph';
import {
  appPassSource,
  captureFrameRenderHost,
  captureTransferList,
  frameCaptureView,
  gbufferExtraTargets,
  passUserFunctions,
} from './frame-capture';
import type { RenderHost } from './render-host';
import type { GraphCapture } from '@render-riff/render-graph';

describe('frame capture (D401, output side)', () => {
  it('captures the game view when it renders, else the first view', () => {
    expect(frameCaptureView(['scene', 'game'])).toBe('game');
    expect(frameCaptureView(['stage1'])).toBe('stage1');
    expect(frameCaptureView([])).toBeNull();
  });

  it('snapshots every G-buffer channel and depth after a G-buffer writer only', () => {
    expect(
      gbufferExtraTargets({
        writes: ['scene', 'depth', 'gbuffer.albedo', 'gbuffer.normal', 'gbuffer.velocity'],
      }),
    ).toEqual(['gbuffer.albedo', 'gbuffer.normal', 'gbuffer.velocity', 'depth']);
    expect(gbufferExtraTargets({ writes: ['scene'] })).toEqual([]);
  });

  it('names the user functions a pass runs (Code tab links)', () => {
    expect(passUserFunctions('scene-meshes')).toEqual([]);
    expect(passUserFunctions('gradeUser')).toEqual(['post.grade']);
    expect(passUserFunctions('fullPass.post')).toEqual(['post.fullpass']);
    expect(passUserFunctions('scene-meshes', { materials: ['material.a'] })).toEqual([
      'material.a',
    ]);
    expect(passUserFunctions('sdf-objects', { sdfMaps: ['sdf.sphere'] })).toEqual(['sdf.sphere']);
    expect(passUserFunctions('vfx-lanes', { lanes: ['vfx.a.update'] })).toEqual(['vfx.a.update']);
    expect(passUserFunctions('stage1-particles')).toEqual(['free-particles.acceleration']);
    expect(passUserFunctions('field')).toEqual(['field.fieldUpdate']);
    expect(passUserFunctions('field-debug')).toEqual([]);
    expect(passUserFunctions('bloom')).toEqual([]);
    expect(
      appPassSource('scene-meshes', (p) => passUserFunctions(p, { materials: ['material.a'] })),
    ).toEqual({
      wgsl: [
        'apps/desktop/src/renderer/src/stage3/scene/mesh-pass.ts',
        'packages/gpu-pass/src/gbuffer.ts',
      ],
      functions: ['material.a'],
    });
    expect(appPassSource('bloom')).toBeUndefined();
    // a pass of `post/`: its GLSL and its file; one that code added under such a name has neither
    const post = new Map([['scan', 'post.scanlines']]);
    expect(appPassSource('post:scan', (p) => passUserFunctions(p, { post }))).toEqual({
      functions: ['post.scanlines'],
      files: ['post/scan.post.json'],
    });
    expect(appPassSource('post:code', (p) => passUserFunctions(p, { post }))).toBeUndefined();
  });

  it('a view that does not render fails after the timeout (and frees the graph for the next one)', async () => {
    const g = createRenderGraph();
    const host = { graph_: g, views: [{ name: 'game' }] } as unknown as RenderHost;
    let fire: (() => void) | null = null;
    const p = captureFrameRenderHost(
      host,
      {},
      { timeoutMs: 10, setTimer: (cb) => (fire = cb), clearTimer: () => {} },
    );
    expect(graphCapturePending(g)).toBe(true);
    fire!();
    await expect(p).rejects.toThrow(/did not render/);
    expect(graphCapturePending(g)).toBe(false);
  });

  it('refuses without a device / views', async () => {
    await expect(
      captureFrameRenderHost({ graph_: null, views: [] } as unknown as RenderHost),
    ).rejects.toThrow(/not ready/);
    await expect(
      captureFrameRenderHost({ graph_: createRenderGraph(), views: [] } as unknown as RenderHost),
    ).rejects.toThrow(/nothing is rendering/);
  });

  it('the transfer list holds every snapshot buffer', () => {
    const a = new ArrayBuffer(8);
    const b = new ArrayBuffer(8);
    const c = { snapshots: [{ data: a }, { data: b }] } as unknown as GraphCapture;
    expect(captureTransferList(c)).toEqual([a, b]);
  });
});
