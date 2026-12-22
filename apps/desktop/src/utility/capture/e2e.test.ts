// End-to-end in Node (no Electron): fake sender -> capture service (session, links, forwarder)
// -> a renderer-like port that decodes and acks. Runs on localhost; USB is simulated with a fake
// usbmuxd that tunnels to the fake sender.
import { decodeFramePayload, findSection, sectionAsFloat32 } from '@render-riff/frame-format';
import { afterEach, describe, expect, it } from 'vitest';
import {
  startFakeSender,
  type FakeSender,
} from '../../../../../packages/frame-format/tools/fake-sender';
import { CAPTURE_DEFAULT_PORT, type CapturePortOutbound } from '../../shared/capture';
import type { BonjourBrowserLike, WifiService } from './discovery';
import type { FramePortLike } from './forwarder';
import { createCaptureService, type CaptureService } from './service';
import { until } from './testing/fake-link';
import { startFakeUsbmuxd, type FakeUsbmuxd } from './testing/fake-usbmuxd';
import { UsbmuxClient, createUsbmuxClient } from './usbmux';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

async function sender(opts: Parameters<typeof startFakeSender>[0] = {}): Promise<FakeSender> {
  const s = await startFakeSender({
    host: '127.0.0.1',
    port: 0,
    bonjour: false,
    fps: 60,
    rgbWidth: 64,
    rgbHeight: 48,
    depthWidth: 64,
    depthHeight: 48,
    ...opts,
  });
  cleanups.push(() => s.close());
  return s;
}
/** Plays the renderer: decodes every frame, records ids, acks (optionally only when told to). */
type RendererPort = FramePortLike & {
  ids: number[];
  controls: number;
  autoAck: boolean;
  cb: ((m: unknown) => void) | null;
  unacked: number[];
  postMessage(m: CapturePortOutbound): void;
  onMessage(cb: (m: unknown) => void): void;
  close(): void;
};

function createRendererPort(): RendererPort {
  const self: RendererPort = {
    ids: [],
    controls: 0,
    autoAck: true,
    cb: null,
    unacked: [],
    postMessage: (m) => postMessageRendererPort(self, m),
    onMessage: (cb) => onMessageRendererPort(self, cb),
    close: () => {},
  };
  return self;
}

function postMessageRendererPort(self: RendererPort, m: CapturePortOutbound): void {
  // Structured clone happens here in Electron; the payload must be a standalone ArrayBuffer.
  const msg = structuredClone(m);
  if (msg.type !== 'frame') {
    if (msg.type === 'control') self.controls++;
    return;
  }
  const frame = decodeFramePayload(new Uint8Array(msg.payload));
  expect(frame.meta.frameId).toBe(msg.frameId);
  expect(findSection(frame, 'rgb')?.format).toBe('jpeg');
  expect(sectionAsFloat32(findSection(frame, 'depth')!).length).toBe(64 * 48);
  expect(findSection(frame, 'confidence')).toBeDefined();
  expect(findSection(frame, 'personMask')).toBeDefined();
  self.ids.push(msg.frameId);
  if (self.autoAck) queueMicrotask(() => self.cb?.({ type: 'ack', frameId: msg.frameId }));
  else self.unacked.push(msg.frameId);
}

function onMessageRendererPort(self: RendererPort, cb: (m: unknown) => void): void {
  self.cb = cb;
}

function ackAllRendererPort(self: RendererPort): void {
  self.autoAck = true;
  for (const id of self.unacked.splice(0)) self.cb?.({ type: 'ack', frameId: id });
}

function strictlyIncreasing(ids: number[]): boolean {
  return ids.every((id, i) => i === 0 || id > ids[i - 1]!);
}
type StubBonjour = BonjourBrowserLike & {
  list: WifiService[];
  cb: (() => void) | null;
  start(cb: () => void): void;
  services(): WifiService[];
  stop(): void;
};

function createStubBonjour(): StubBonjour {
  const self: StubBonjour = {
    list: [],
    cb: null,
    start: (cb) => startStubBonjour(self, cb),
    services: () => servicesStubBonjour(self),
    stop: () => {},
  };
  return self;
}

function startStubBonjour(self: StubBonjour, cb: () => void): void {
  self.cb = cb;
}

function servicesStubBonjour(self: StubBonjour): WifiService[] {
  return self.list;
}

function service(
  opts: { usbmux?: UsbmuxClient | null; bonjour?: BonjourBrowserLike | null } = {},
): CaptureService {
  const svc = createCaptureService({
    usbmux: opts.usbmux ?? null,
    bonjour: opts.bonjour ?? null,
    emitStatus: () => {},
    sessionOptions: { baseDelayMs: 20, maxDelayMs: 200, pingIntervalMs: 50 },
    forwarderOptions: { maxInFlight: 2, queueCapacity: 2 },
    usbRetryMs: 50,
  });
  cleanups.push(() => svc.dispose());
  return svc;
}

describe('capture e2e (fake sender, localhost)', () => {
  it('receives N decodable frames with monotonic ids over TCP', async () => {
    const s = await sender();
    const svc = service();
    const port = createRendererPort();
    svc.attachPort(port);
    await svc.handle({
      id: 1,
      type: 'connect',
      target: { kind: 'tcp', host: '127.0.0.1', port: s.port },
    });
    await until(() => port.ids.length >= 30, 5000, '30 frames');
    expect(strictlyIncreasing(port.ids)).toBe(true);
    const st = svc.status();
    expect(st.state).toBe('connected');
    expect(st.link).toBe('wifi');
    expect(st.stats.framesForwarded).toBeGreaterThanOrEqual(30);
    expect(st.stats.fps).toBeGreaterThan(0);
  });

  it('reconnects after --drop-after, with no duplicate ids even when the sender resends', async () => {
    const s = await sender({ dropAfter: 15, overlap: 3 });
    const svc = service();
    const port = createRendererPort();
    svc.attachPort(port);
    await svc.handle({
      id: 1,
      type: 'connect',
      target: { kind: 'tcp', host: '127.0.0.1', port: s.port },
    });
    await until(() => svc.status().stats.reconnects >= 3, 8000, '3 reconnects');
    await until(() => port.ids.length >= 45, 8000, '45 frames');
    expect(new Set(port.ids).size).toBe(port.ids.length);
    expect(strictlyIncreasing(port.ids)).toBe(true);
    expect(svc.status().stats.duplicatesDropped).toBeGreaterThan(0);
    expect(s.connections).toBeGreaterThanOrEqual(4);
  });

  it('estimates the device clock offset within tolerance on localhost', async () => {
    const skew = 123_456.5;
    const s = await sender({ clockSkewMs: skew });
    const svc = service();
    svc.attachPort(createRendererPort());
    await svc.handle({
      id: 1,
      type: 'connect',
      target: { kind: 'tcp', host: '127.0.0.1', port: s.port },
    });
    await until(() => svc.status().stats.clockOffsetMs !== null, 3000, 'first pong');
    await new Promise((r) => setTimeout(r, 300)); // a few more samples
    const st = svc.status().stats;
    expect(Math.abs(st.clockOffsetMs! - skew)).toBeLessThan(5);
    expect(st.rttMs).toBeLessThan(50);
    expect(Math.abs(st.latencyMs!)).toBeLessThan(200);
  });

  it('keeps the queue bounded when the renderer stops acking, then resumes', async () => {
    const s = await sender();
    const svc = service();
    const port = createRendererPort();
    port.autoAck = false;
    svc.attachPort(port);
    await svc.handle({
      id: 1,
      type: 'connect',
      target: { kind: 'tcp', host: '127.0.0.1', port: s.port },
    });
    await until(() => svc.status().stats.framesDropped >= 10, 5000, 'drops');
    expect(port.ids.length).toBe(2); // maxInFlight
    expect(svc.status().stats.queueDepth).toBeLessThanOrEqual(2);
    const before = port.ids.length;
    ackAllRendererPort(port);
    await until(() => port.ids.length >= before + 10, 5000, 'resume');
    expect(strictlyIncreasing(port.ids)).toBe(true);
  });

  it('honours stop: disconnect stops the stream and does not redial', async () => {
    const s = await sender();
    const svc = service();
    const port = createRendererPort();
    svc.attachPort(port);
    await svc.handle({
      id: 1,
      type: 'connect',
      target: { kind: 'tcp', host: '127.0.0.1', port: s.port },
    });
    await until(() => port.ids.length >= 5, 5000, 'frames');
    await svc.handle({ id: 2, type: 'disconnect' });
    await new Promise((r) => setTimeout(r, 100));
    const n = port.ids.length;
    const conns = s.connections;
    await new Promise((r) => setTimeout(r, 200));
    expect(port.ids.length).toBe(n);
    expect(s.connections).toBe(conns);
    expect(svc.status().state).toBe('idle');
  });
});

describe('capture e2e over a fake usbmuxd', () => {
  async function mux(): Promise<FakeUsbmuxd> {
    const m = await startFakeUsbmuxd();
    cleanups.push(() => m.close());
    return m;
  }

  it('auto picks the USB device and lists it', async () => {
    const s = await sender();
    const m = await mux();
    m.attach({
      deviceId: 5,
      serialNumber: '00008140-000A1B2C3D4E',
      portMap: { [CAPTURE_DEFAULT_PORT]: s.port },
    });
    const svc = service({ usbmux: createUsbmuxClient({ socketPath: m.socketPath }) });
    await until(() => svc.list().length === 1, 2000, 'usb device listed');
    expect(svc.list()[0]).toMatchObject({ link: 'usb', target: { kind: 'usb', deviceId: 5 } });
    expect(svc.list()[0]!.label).not.toContain('000A1B2C3D4E');
    const port = createRendererPort();
    svc.attachPort(port);
    await svc.handle({ id: 1, type: 'connect', target: { kind: 'auto' } });
    await until(() => port.ids.length >= 10, 5000, 'usb frames');
    expect(svc.status().link).toBe('usb');
    expect(svc.status().endpoint).toBe(`usb:5:${CAPTURE_DEFAULT_PORT}`);
  });

  it('auto stays on USB-only: Bonjour devices are ignored, and Wi-Fi works only when chosen', async () => {
    const s = await sender();
    const m = await mux();
    const bonjour = createStubBonjour();
    bonjour.list.push({
      name: 'phone',
      host: 'phone.local',
      port: s.port,
      addresses: ['127.0.0.1'],
    });
    const svc = service({ usbmux: createUsbmuxClient({ socketPath: m.socketPath }), bonjour });
    const port = createRendererPort();
    svc.attachPort(port);
    await svc.handle({ id: 1, type: 'connect', target: { kind: 'auto' } });
    await new Promise((res) => setTimeout(res, 400));
    expect(port.ids.length).toBe(0);
    expect(svc.status().link).toBeNull();
    expect(svc.status().lastError).toMatch(/USB/);

    m.attach({ deviceId: 5, serialNumber: 'SERIAL', portMap: { [CAPTURE_DEFAULT_PORT]: s.port } });
    await until(() => svc.status().link === 'usb', 5000, 'usb after plug in');
    await until(() => port.ids.length >= 10, 5000, 'usb frames');

    await svc.handle({ id: 2, type: 'connect', target: { kind: 'wifi' } });
    await until(() => svc.status().link === 'wifi', 5000, 'explicit wifi');
    expect(strictlyIncreasing(port.ids)).toBe(true);
  });
});
