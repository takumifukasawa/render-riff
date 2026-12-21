import { describe, expect, it, vi } from 'vitest';
import type { GraphPass } from '@render-riff/render-graph';
import type { HostView, RenderHost } from '../../host/render-host';

// The view is driven with a stub host (below): route the RenderHost functions
// (`<member>RenderHost(host, ...)`) to the stub's member of the same name.
vi.mock('../../host/render-host', async (importActual) => {
  const actual = await importActual<Record<string, unknown>>();
  const out: Record<string, unknown> = { ...actual };
  for (const [k, v] of Object.entries(actual)) {
    if (typeof v !== 'function' || !k.endsWith('RenderHost') || k === 'createRenderHost') continue;
    const member = k.slice(0, -'RenderHost'.length);
    out[k] = (h: Record<string, unknown>, ...a: unknown[]) =>
      typeof h[member] === 'function'
        ? (h[member] as (...x: unknown[]) => unknown)(...a)
        : member in h
          ? h[member]
          : (v as (...x: unknown[]) => unknown)(h, ...a);
  }
  return out;
});
import { createCameraRig, captureViewCameraRig, frameCameraRig } from '../camera/camera-rig';
import { perspectiveFov } from '../camera/conventions';
import { identity } from '../camera/mat4';
import { CAMERA_UNIFORM_BYTES } from '../camera/uniforms';
import {
  createGameTabView,
  GAME_TAB_CAMERA_PASS,
  GAME_TAB_VIEW,
  activeCameraFrame,
  gameTabRenderSize,
  reaspectCameraFrame,
} from './game-tab-view';

vi.stubGlobal('GPUBufferUsage', { COPY_SRC: 4, COPY_DST: 8 });

function mainFrame(w: number, h: number) {
  const rig = createCameraRig();
  const c = captureViewCameraRig(rig, 0, w, h);
  const view = {
    cameraToWorld: identity(),
    proj: perspectiveFov(40, w / h, c.near, c.far),
    near: c.near,
    far: c.far,
    background: 0,
  };
  return frameCameraRig(rig, c, view, 'free', w, h);
}

describe('activeCameraFrame (T419c dynamic resolution)', () => {
  it('full scale: the same frame', () => {
    const game = mainFrame(256, 144);
    expect(activeCameraFrame(game, 1)).toBe(game);
  });

  it('below 1: only the output size shrinks to the active rect (projection kept)', () => {
    const game = mainFrame(256, 144);
    const cam = activeCameraFrame(game, 0.5);
    expect([cam.outputWidth, cam.outputHeight]).toEqual([128, 72]);
    expect(cam.proj).toEqual(game.proj);
    expect(cam.viewProj).toEqual(game.viewProj);
    expect(game.outputWidth).toBe(256);
  });
});

describe('game tab view (GV01)', () => {
  it('re-aspects the Main Camera: vertical fov kept, horizontal follows the new aspect', () => {
    const game = mainFrame(1170, 2532); // iPhone portrait
    const cam = reaspectCameraFrame(game, 1920, 1080);
    const want = perspectiveFov(40, 1920 / 1080, game.near, game.far);
    expect(cam.proj[0]).toBeCloseTo(want[0]!, 9);
    expect(cam.proj[5]).toBeCloseTo(game.proj[5]!, 9);
    expect([cam.outputWidth, cam.outputHeight]).toEqual([1920, 1080]);
    expect(cam.view).toEqual(game.view);
    // the game frame itself is untouched (the output keeps its frame)
    expect(game.outputWidth).toBe(1170);
    expect(game.proj[0]).toBeCloseTo(perspectiveFov(40, 1170 / 2532, game.near, game.far)[0]!, 9);
  });

  it('render size: exact sizes as asked (clamped), aspects fitted into the preset', () => {
    const host = { preset: '1080p' } as unknown as RenderHost;
    expect(gameTabRenderSize(host, { width: 1920, height: 1080, exact: true })).toEqual({
      width: 1920,
      height: 1080,
    });
    expect(gameTabRenderSize(host, { width: 20000, height: 10, exact: true }, 4096)).toEqual({
      width: 4096,
      height: 10,
    });
    // an aspect (the editor's tab-fitted size of it) never renders above the preset
    expect(gameTabRenderSize(host, { width: 3840, height: 2160, exact: false })).toEqual({
      width: 1920,
      height: 1080,
    });
    expect(gameTabRenderSize(host, { width: 1600, height: 900, exact: false })).toEqual({
      width: 1600,
      height: 900,
    });
  });

  it('renders at the asked size with its own camera copy; dispose removes view and pass', () => {
    const buffers: { destroy: () => void }[] = [];
    const device = {
      createBuffer: vi.fn(() => {
        const b = { destroy: vi.fn() };
        buffers.push(b);
        return b;
      }),
      queue: { writeBuffer: vi.fn() },
      limits: { maxTextureDimension2D: 8192 },
    };
    const canvasTex = { label: 'game tab canvas' };
    const context = { getCurrentTexture: () => canvasTex, unconfigure: vi.fn() };
    const passes: { pass: GraphPass; at: unknown; removed: boolean }[] = [];
    let view: HostView | null = null;
    const host = {
      device,
      preset: '1080p',
      configureCanvas: vi.fn(() => ({ context, format: 'bgra8unorm' })),
      addPass: (pass: GraphPass, at: unknown) => {
        const e = { pass, at, removed: false };
        passes.push(e);
        return () => void (e.removed = true);
      },
      addView: (v: HostView) => {
        view = v;
        return () => void (view = null);
      },
    } as unknown as RenderHost;
    const canvas = { width: 300, height: 150 } as unknown as HTMLCanvasElement;
    const onFrame = vi.fn();
    const gameCam = mainFrame(1170, 2532);
    const gameBuf = { label: 'game camera' } as unknown as GPUBuffer;
    let game: { cam: typeof gameCam; cameraBuffer: GPUBuffer; capture: never } | null = null;
    const gv = createGameTabView({
      host,
      surface: { canvas, render: () => ({ width: 1920, height: 1080, exact: true }), onFrame },
      game: () => game,
    });
    expect(passes[0]!.at).toEqual({ after: 'stage3-clear' });
    expect(passes[0]!.pass).toMatchObject({ name: GAME_TAB_CAMERA_PASS, views: [GAME_TAB_VIEW] });
    const v = view! as HostView;
    expect(v.name).toBe(GAME_TAB_VIEW);
    expect(v.output()).toBeNull();
    game = { cam: gameCam, cameraBuffer: gameBuf, capture: {} as never };
    expect(v.output()).toBe(canvasTex);
    expect([canvas.width, canvas.height]).toEqual([1920, 1080]);
    expect(gv.renderSize()).toEqual({ width: 1920, height: 1080 });
    expect(v.resolution!()).toEqual({ width: 1920, height: 1080 });
    const inputs = v.camera() as { cam: { outputWidth: number }; cameraBuffer: GPUBuffer };
    expect(inputs.cam.outputWidth).toBe(1920);
    expect(inputs.cameraBuffer).toBe(gameBuf);
    expect(gameCam.outputWidth).toBe(1170);
    const encoder = { copyBufferToBuffer: vi.fn() };
    passes[0]!.pass.encode!(encoder as unknown as GPUCommandEncoder, {} as never);
    expect(encoder.copyBufferToBuffer).toHaveBeenCalledWith(
      buffers[0],
      0,
      gameBuf,
      0,
      CAMERA_UNIFORM_BYTES,
    );
    v.afterSubmit!();
    expect(onFrame).toHaveBeenCalledTimes(1);
    gv.dispose();
    expect(view).toBeNull();
    expect(passes[0]!.removed).toBe(true);
    expect(buffers[0]!.destroy).toHaveBeenCalled();
    expect(context.unconfigure).toHaveBeenCalled();
  });
});
