// RA1: the Stage 3 view on a render host with a fake GPU: what it keeps of a device, and when the
// HUD's error line goes away.
import { afterEach, expect, it, vi } from 'vitest';
import { fakeFrames, fakeGpu } from '../../engine/testing/fake-gpu';
import { acquireDeviceRenderHost, createRenderHost } from '../../host/render-host';
import {
  createStage3View,
  getStateStage3View,
  startStage3View,
  stopStage3View,
} from './stage3-view';

vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, STORAGE: 128, VERTEX: 32, COPY_DST: 8 });
vi.stubGlobal('GPUTextureUsage', { RENDER_ATTACHMENT: 16, TEXTURE_BINDING: 4, COPY_DST: 2 });
afterEach(() => vi.restoreAllMocks());

const flush = () => new Promise((r) => setTimeout(r, 0));

/** Every method does nothing and gives this back. */
const noop: object = new Proxy({}, { get: () => () => noop });

/** What the shared fake device lacks and this view uses. */
function complete(device: object) {
  Object.assign(device, {
    removeEventListener: vi.fn(),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createCommandEncoder: () => noop,
  });
}

async function setup() {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const g = fakeGpu();
  const f = fakeFrames();
  complete(g.device);
  Object.assign(g.context, { unconfigure: vi.fn() });
  const host = createRenderHost({
    gpu: g.gpu,
    requestFrame: f.requestFrame,
    cancelFrame: f.cancelFrame,
    log: { log() {}, warn() {}, error() {} },
  });
  await acquireDeviceRenderHost(host);
  const open = () => {
    const v = createStage3View({ canvas: g.canvas, source: null, host, domInput: false });
    startStage3View(v);
    f.tick();
    return v;
  };
  return { g, f, host, open };
}

it('opening and closing the view leaves no reaction on the device', async () => {
  const { g, host, open } = await setup();
  const then = vi.spyOn(g.device.lost, 'then');
  for (let i = 0; i < 2; i++) {
    const v = open();
    expect(v.gpu?.device).toBe(g.device);
    stopStage3View(v);
  }
  expect(then).not.toHaveBeenCalled();
  expect(host.lostListeners.size).toBe(0);
});

it('a lost device is shown, and no longer once the view draws on the next one', async () => {
  const { g, f, open } = await setup();
  const v = open();
  g.lose('unknown');
  await flush();
  expect(getStateStage3View(v).error).toBe('GPU device lost (unknown): gone');
  expect(v.gpu).toBeNull();
  await flush();
  complete(g.devices[1]!);
  f.tick();
  expect(v.gpu?.device).toBe(g.devices[1]);
  expect(getStateStage3View(v).error).toBeNull();
});

it('a failing pass is shown until it runs again', async () => {
  const { f, open } = await setup();
  const v = open();
  let bad = true;
  v.passes.add({
    name: 'flaky',
    slot: 'opaque',
    prepare: () => {
      if (bad) throw new Error('boom');
    },
  });
  f.tick();
  expect(getStateStage3View(v).error).toBe('pass flaky prepare failed: boom');
  bad = false;
  f.tick();
  expect(getStateStage3View(v).error).toBeNull();
  bad = true; // the same failure again
  f.tick();
  expect(getStateStage3View(v).error).toBe('pass flaky prepare failed: boom');
});
