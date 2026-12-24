// S1H: a resting view (the stage-1 view under the open stage-3 view) on the real host + graph.
import { describe, expect, it, vi } from 'vitest';
import {
  addPostHistory,
  createPostHistories,
  createUserPostPass,
  postHistoryBytes,
} from '@render-riff/render-graph/standard';
import { fakeFrames, fakeGpu } from '../engine/testing/fake-gpu';
import { captureFrameRenderHost } from './frame-capture';
import { describeGraphRenderHost } from './graph-describe';
import {
  acquireDeviceRenderHost,
  addClientRenderHost,
  addPassRenderHost,
  addPostPassRenderHost,
  addViewRenderHost,
  afterNextGraphFrameRenderHost,
  createRenderHost,
  statsRenderHost,
  type HostView,
} from './render-host';

const quietLog = { log: () => {}, warn: () => {}, error: () => {} };

async function setup() {
  const g = fakeGpu();
  const f = fakeFrames();
  const host = createRenderHost({
    gpu: g.gpu,
    requestFrame: f.requestFrame,
    cancelFrame: f.cancelFrame,
    log: quietLog,
  });
  await acquireDeviceRenderHost(host);
  addClientRenderHost(host, { frame: () => {} });
  const tex = g.context.getCurrentTexture() as unknown as GPUTexture;
  const s = { resting: false, gameDraws: true };
  const output = vi.fn(() => tex);
  const view = (name: string, o: Partial<HostView>): HostView => ({
    name,
    canvasSize: () => ({ width: 320, height: 200 }),
    output: () => tex,
    camera: () => null,
    ...o,
  });
  addViewRenderHost(host, view('stage1', { output, resting: () => s.resting }));
  addViewRenderHost(host, view('game', { output: () => (s.gameDraws ? tex : null) }));
  const ran = () => host.lastViews.map((v) => v.name);
  return { g, f, host, s, output, ran };
}

describe('a resting view (S1H)', () => {
  it('is not executed and its canvas is not asked for; it draws again on the first frame after', async () => {
    const { f, host, s, output, ran } = await setup();
    f.tick();
    expect(ran()).toEqual(['stage1', 'game']);
    s.resting = true;
    output.mockClear();
    f.tick();
    f.tick();
    expect(ran()).toEqual(['game']);
    expect(output).not.toHaveBeenCalled();
    expect(statsRenderHost(host).viewFrames).toEqual({ stage1: 1, game: 3 });
    s.resting = false;
    f.tick();
    expect(ran()).toEqual(['stage1', 'game']);
    expect(statsRenderHost(host).viewFrames).toEqual({ stage1: 2, game: 4 });
  });

  it('stands in when no other view draws: the frame is submitted and its listeners run', async () => {
    const { f, host, s, ran } = await setup();
    s.resting = true;
    s.gameDraws = false;
    const after = vi.fn();
    afterNextGraphFrameRenderHost(host, after);
    f.tick();
    expect(ran()).toEqual(['stage1']);
    expect(after).toHaveBeenCalledTimes(1);
    s.gameDraws = true;
    f.tick();
    expect(ran()).toEqual(['game']);
  });

  it('its `prev` histories are freed: also after a short rest the first frame reads its input', async () => {
    const { g, f, host, s } = await setup();
    const histories = createPostHistories();
    addPostPassRenderHost(host, {
      point: 'final',
      priority: 0,
      pass: createUserPostPass({
        id: 'a',
        pipeline: () => ({}) as GPURenderPipeline,
        history: addPostHistory(histories, 'a'),
      }),
    });
    /** Did a draw of this frame bind the stage-1 history? */
    const readsHistory = () => {
      g.device.createBindGroup.mockClear();
      f.tick();
      return g.device.createBindGroup.mock.calls.some(([d]) =>
        [...d.entries].some(
          (e) => (e.resource as { label?: string } | null)?.label === 'post:a history stage1',
        ),
      );
    };
    expect(readsHistory()).toBe(false);
    expect(readsHistory()).toBe(true);
    const both = postHistoryBytes(histories);
    s.resting = true;
    f.tick();
    expect(postHistoryBytes(histories)).toBe(both / 2); // the game view's stays
    s.resting = false;
    expect(readsHistory()).toBe(false);
    expect(readsHistory()).toBe(true);
  });

  it('every pass is told to drop what it keeps for the view, once per rest', async () => {
    const { f, host, s } = await setup();
    const releaseView = vi.fn();
    addPassRenderHost(host, {
      name: 'keeps',
      queue: 'opaque',
      writes: ['scene'],
      encode: () => {},
      releaseView,
    });
    f.tick();
    s.resting = true;
    f.tick();
    f.tick();
    expect(releaseView.mock.calls).toEqual([['stage1']]);
  });

  it('the HUD timings leave out its last numbers; graph.describe says it did not run', async () => {
    const { f, host, s } = await setup();
    addPassRenderHost(host, {
      name: 'only-stage1',
      queue: 'opaque',
      views: ['stage1'],
      writes: ['scene'],
      compute: () => {},
      encode: () => {},
    });
    const names = () => statsRenderHost(host).timings.passes.map((p) => p.name);
    f.tick();
    expect(names()).toEqual(
      expect.arrayContaining(['stage1/tonemap', 'compute/only-stage1', 'game/tonemap']),
    );
    s.resting = true;
    f.tick();
    expect(names().filter((n) => n.includes('stage1'))).toEqual([]);
    expect(names()).toContain('game/tonemap');
    const v = describeGraphRenderHost(host)!.views.find((x) => x.name === 'stage1')!;
    expect(v).toMatchObject({ ranLastFrame: false, passes: [] });
  });

  it('a frame capture does not wait for it: refused at once when only it is there', async () => {
    const { host, s } = await setup();
    s.resting = true;
    host.views.splice(1, 1);
    await expect(captureFrameRenderHost(host)).rejects.toThrow(/nothing is rendering/);
  });
});
