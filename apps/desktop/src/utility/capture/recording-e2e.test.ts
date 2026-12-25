// Record from the fake sender, then play the clip back through the same forwarder / port.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startFakeSender } from '../../../../../packages/frame-format/tools/fake-sender';
import type {
  CapturePortOutbound,
  PlaybackStatus,
  RecordingInfo,
  RecordingStatus,
} from '../../shared/capture';
import type { FramePortLike } from './forwarder';
import { createCaptureService, type CaptureServiceDeps } from './service';
import { until } from './testing/fake-link';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});
type Port = FramePortLike & {
  frames: { id: number; source: string | undefined }[];
  cb: ((m: unknown) => void) | null;
  postMessage(m: CapturePortOutbound): void;
  onMessage(cb: (m: unknown) => void): void;
  close(): void;
};

function createPort(): Port {
  const self: Port = {
    frames: [],
    cb: null,
    postMessage: (m) => postMessagePort(self, m),
    onMessage: (cb) => onMessagePort(self, cb),
    close: () => {},
  };
  return self;
}

function postMessagePort(self: Port, m: CapturePortOutbound): void {
  if (m.type !== 'frame') return;
  self.frames.push({ id: m.frameId, source: m.source });
  queueMicrotask(() => self.cb?.({ type: 'ack', frameId: m.frameId }));
}

function onMessagePort(self: Port, cb: (m: unknown) => void): void {
  self.cb = cb;
}

function ofPort(self: Port, source: string) {
  return self.frames.filter((f) => f.source === source).map((f) => f.id);
}

async function rig(extra: Partial<CaptureServiceDeps> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'rrclip-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const s = await startFakeSender({
    host: '127.0.0.1',
    port: 0,
    bonjour: false,
    fps: 30,
    rgbWidth: 32,
    rgbHeight: 24,
    depthWidth: 32,
    depthHeight: 24,
  });
  cleanups.push(() => s.close());
  const svc = createCaptureService({
    usbmux: null,
    bonjour: null,
    emitStatus: () => {},
    sessionOptions: { baseDelayMs: 20, maxDelayMs: 200, pingIntervalMs: 50 },
    recordingsDir: dir,
    ...extra,
  });
  cleanups.push(() => svc.dispose());
  const port = createPort();
  svc.attachPort(port);
  await svc.handle({
    id: 1,
    type: 'connect',
    target: { kind: 'tcp', host: '127.0.0.1', port: s.port },
  });
  await until(() => port.frames.length >= 3, 5000, 'live frames');
  let n = 10;
  const call = async <T>(req: object): Promise<T> => {
    const r = await svc.handle({ id: n++, ...req } as never);
    if (r.type !== 'reply' || !r.ok) throw new Error(JSON.stringify(r));
    return r.value as T;
  };
  return { svc, port, call };
}

describe('recording + playback (fake sender, real files)', () => {
  it('records live frames, lists the clip, loops it through the same port', async () => {
    const { svc, port, call } = await rig();
    await call({ type: 'record-start', maxSeconds: 30 });
    await new Promise((r) => setTimeout(r, 700));
    expect(svc.status().recording?.active).toBe(true);
    // CF1: the clip being written is not a broken one: it is listed when it is done
    expect(await call<RecordingInfo[]>({ type: 'recordings-list' })).toEqual([]);
    const st = await call<RecordingStatus>({ type: 'record-stop' });
    expect(st.active).toBe(false);
    expect(st.frames).toBeGreaterThan(8);
    expect(st.error).toBeNull();

    const list = await call<RecordingInfo[]>({ type: 'recordings-list' });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ frames: st.frames, recovered: false });
    expect(list[0]!.file).toMatch(/\.rrclip$/);

    // Playback replaces the live feed.
    const liveBefore = ofPort(port, 'live').length;
    await call<PlaybackStatus>({ type: 'play', file: list[0]!.file, loop: true });
    await until(() => ofPort(port, 'recorded').length >= st.frames * 2, 8000, 'two passes');
    const rec = ofPort(port, 'recorded');
    expect(rec.slice(0, st.frames)).toEqual(rec.slice(st.frames, st.frames * 2)); // ids repeat per loop
    expect(svc.status().playback).toMatchObject({ active: true, loop: true });
    expect(svc.status().playback!.loops).toBeGreaterThanOrEqual(1);
    expect(ofPort(port, 'live').length - liveBefore).toBeLessThan(5); // live paused while playing

    expect(await call<PlaybackStatus>({ type: 'play-loop', loop: false })).toMatchObject({
      active: true,
      loop: false,
    });
    await call({ type: 'play-stop' });
    expect(svc.status().playback!.active).toBe(false);
    const n = port.frames.length;
    await until(() => port.frames.length > n, 3000, 'live resumes');
    expect(port.frames.at(-1)!.source).toBe('live');
  });

  it('rejects path-like file names', async () => {
    const { svc } = await rig();
    for (const file of ['../x.rrclip', 'a/b.rrclip', 'x.txt', '']) {
      const r = await svc.handle({ id: 1, type: 'play', file, loop: false });
      expect(r).toMatchObject({ ok: false });
    }
  });

  it('a stuck disk never stalls live forwarding', async () => {
    const gate = new Promise<void>(() => {}); // never resolves
    const { svc, port, call } = await rig({
      recorderDeps: {
        open: () => Promise.resolve({ write: () => gate, close: () => Promise.resolve() }),
        maxQueuedBytes: 200_000,
      },
    });
    await call({ type: 'record-start' });
    const before = port.frames.length;
    await until(() => port.frames.length >= before + 40, 6000, '40 more live frames');
    const rec = svc.status().recording!;
    expect(rec.active).toBe(true);
    expect(rec.frames).toBe(0);
    expect(rec.droppedToDisk).toBeGreaterThan(0);
    expect(ofPort(port, 'live').length).toBe(port.frames.length);
  });
});
