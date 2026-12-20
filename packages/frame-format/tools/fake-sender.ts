// Fake iPhone capture server (for Mac-side development and tests without a phone).
//
// Behaves like the iOS app: listens on TCP, advertises `_renderriff._tcp` over Bonjour, and
// streams synthetic frames (frame-format v1) after `start`, until `stop`. Answers ping with pong
// (device clock = Mac clock + clockSkewMs), applies `config` (fps, rgb size/quality, personMask),
// sends `status` once per second. Frame ids are one counter per sender ("device session"), so
// they continue across reconnects. CLI: scripts/fake-sender.mjs.
import net from 'node:net';
import Bonjour from 'bonjour-service';
import {
  createMessageReader,
  pushMessageReader,
  decodeMessage,
  encodeControlMessage,
  encodeFrameMessage,
  type ControlMessage,
} from '../src/index';
import { makeSyntheticFrame, type SyntheticOptions } from './synthetic';

export const FAKE_SENDER_DEFAULT_PORT = 47800;
export const BONJOUR_TYPE = 'renderriff';

export interface FakeSenderOptions extends SyntheticOptions {
  /** TCP port (0 = ephemeral). Default 47800. */
  port?: number;
  /** Listen address. Default 0.0.0.0 (all interfaces), tests use 127.0.0.1. */
  host?: string;
  fps?: number;
  /** Advertise over Bonjour. Default true. */
  bonjour?: boolean;
  /** Bonjour instance name. */
  name?: string;
  /** Close each connection after sending this many frames (simulates a dropped link). */
  dropAfter?: number | null;
  /** On a new connection, first resend this many of the most recent frames (overlap). */
  overlap?: number;
  /** device clock - Mac clock, ms (for clock-offset tests). */
  clockSkewMs?: number;
  /** Start streaming without waiting for `start` (debugging with nc). Default false. */
  autoStart?: boolean;
  log?: (line: string) => void;
}

export interface FakeSender {
  readonly port: number;
  /** Frames written to sockets, total. */
  readonly framesSent: number;
  /** Frame ids generated so far (the last one), 0 before the first. */
  readonly lastFrameId: number;
  readonly connections: number;
  close(): Promise<void>;
}

interface Client {
  sock: net.Socket;
  streaming: boolean;
  sentOnThisConnection: number;
  framesDropped: number;
}

/** Above this many unsent bytes for a client, new frames are skipped for it (device-side drop). */
const MAX_BACKLOG_BYTES = 8 * 1024 * 1024;

export async function startFakeSender(opts: FakeSenderOptions = {}): Promise<FakeSender> {
  const log = opts.log ?? (() => {});
  const skew = opts.clockSkewMs ?? 0;
  const deviceNow = () => performance.timeOrigin + performance.now() + skew;
  const t0 = performance.now();
  let fps = opts.fps ?? 30;
  const synth: SyntheticOptions = {
    rgbWidth: opts.rgbWidth,
    rgbHeight: opts.rgbHeight,
    depthWidth: opts.depthWidth,
    depthHeight: opts.depthHeight,
    quality: opts.quality,
    personMask: opts.personMask,
  };
  const clients = new Set<Client>();
  const history: Uint8Array[] = [];
  const overlap = opts.overlap ?? 0;
  let nextId = 1;
  let framesSent = 0;
  let connections = 0;

  const send = (c: Client, bytes: Uint8Array) => {
    if (!c.sock.destroyed) c.sock.write(bytes);
  };
  const sendControl = (c: Client, m: ControlMessage) => send(c, encodeControlMessage(m));

  const sendFrame = (c: Client, bytes: Uint8Array) => {
    if (c.sock.writableLength > MAX_BACKLOG_BYTES) {
      c.framesDropped++;
      return;
    }
    send(c, bytes);
    framesSent++;
    c.sentOnThisConnection++;
    if (opts.dropAfter != null && c.sentOnThisConnection >= opts.dropAfter) {
      log(`[fake-sender] dropping connection after ${c.sentOnThisConnection} frames`);
      // Let the last frame flush, then cut the link (like a cable pull).
      c.sock.end(() => c.sock.destroy());
      c.streaming = false;
    }
  };

  const tick = () => {
    const streaming = [...clients].filter((c) => c.streaming);
    if (streaming.length === 0) return;
    const id = nextId++;
    const t = (performance.now() - t0) / 1000;
    const f = makeSyntheticFrame(id, t, deviceNow(), synth);
    const bytes = encodeFrameMessage(f.meta, f.sections);
    history.push(bytes);
    if (history.length > Math.max(overlap, 1)) history.shift();
    for (const c of streaming) sendFrame(c, bytes);
  };
  let ticker = setInterval(tick, 1000 / fps);
  const setFps = (n: number) => {
    fps = Math.max(1, Math.min(120, n));
    clearInterval(ticker);
    ticker = setInterval(tick, 1000 / fps);
  };

  const statusTimer = setInterval(() => {
    for (const c of clients) {
      sendControl(c, {
        kind: 'status',
        status: {
          state: c.streaming ? 'streaming' : 'idle',
          fps,
          framesSent: c.sentOnThisConnection,
          framesDropped: c.framesDropped,
          personMaskSupported: true,
          link: 'wifi',
        },
      });
    }
  }, 1000);

  const handle = (c: Client, m: ReturnType<typeof decodeMessage>) => {
    switch (m.kind) {
      case 'ping': {
        const t1 = deviceNow();
        sendControl(c, { kind: 'pong', t0: m.t0, t1, t2: deviceNow() });
        return;
      }
      case 'start':
        if (!c.streaming) {
          c.streaming = true;
          log('[fake-sender] start');
          if (overlap > 0) for (const bytes of history.slice(-overlap)) sendFrame(c, bytes);
        }
        return;
      case 'stop':
        c.streaming = false;
        log('[fake-sender] stop');
        return;
      case 'config':
        setFps(m.config.fps);
        synth.rgbWidth = Math.min(960, m.config.rgb.width);
        synth.rgbHeight = Math.min(720, m.config.rgb.height);
        synth.quality = m.config.rgb.quality;
        synth.personMask = m.config.personMask;
        log(`[fake-sender] config fps=${fps} rgb=${synth.rgbWidth}x${synth.rgbHeight}`);
        return;
      default:
        return;
    }
  };

  const server = net.createServer((sock) => {
    connections++;
    sock.setNoDelay(true);
    const c: Client = {
      sock,
      streaming: opts.autoStart ?? false,
      sentOnThisConnection: 0,
      framesDropped: 0,
    };
    clients.add(c);
    log(`[fake-sender] client ${sock.remoteAddress ?? '?'}:${sock.remotePort ?? '?'} connected`);
    const reader = createMessageReader({ maxPayloadBytes: 1024 * 1024 });
    sock.on('data', (chunk: Buffer) => {
      try {
        for (const raw of pushMessageReader(reader, chunk)) handle(c, decodeMessage(raw));
      } catch (e) {
        sendControl(c, { kind: 'error', code: 'bad-message', message: String(e) });
        sock.destroy();
      }
    });
    sock.on('error', () => {});
    sock.on('close', () => {
      clients.delete(c);
      log('[fake-sender] client disconnected');
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? FAKE_SENDER_DEFAULT_PORT, opts.host ?? '0.0.0.0', () => resolve());
  });
  const port = (server.address() as net.AddressInfo).port;

  let bonjour: Bonjour | null = null;
  if (opts.bonjour ?? true) {
    bonjour = new Bonjour();
    bonjour.publish({
      name: opts.name ?? `render-riff fake sender ${port}`,
      type: BONJOUR_TYPE,
      port,
    });
    log(`[fake-sender] advertising _${BONJOUR_TYPE}._tcp on port ${port}`);
  }
  log(`[fake-sender] listening on ${opts.host ?? '0.0.0.0'}:${port} at ${fps} fps`);

  return {
    port,
    get framesSent() {
      return framesSent;
    },
    get lastFrameId() {
      return nextId - 1;
    },
    get connections() {
      return connections;
    },
    async close() {
      clearInterval(ticker);
      clearInterval(statusTimer);
      for (const c of clients) c.sock.destroy();
      if (bonjour) {
        const b = bonjour;
        await new Promise<void>((r) => b.unpublishAll(() => r()));
        b.destroy();
      }
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}
