/**
 * Minimal usbmuxd client (no libimobiledevice). Talks to `/var/run/usbmuxd` with the
 * plist protocol (version 1, message type 8):
 *
 *   packet = [u32 LE totalLength][u32 LE version=1][u32 LE type=8][u32 LE tag] + XML plist
 *
 * - ListDevices -> {DeviceList: [{DeviceID, MessageType: 'Attached', Properties}]}
 * - Listen      -> {MessageType: 'Result', Number: 0}, then Attached / Detached events
 * - Connect {DeviceID, PortNumber} -> Result; on Number 0 the same socket becomes a raw TCP
 *   pipe to that port on the device. PortNumber is the port in network byte order.
 */
import net from 'node:net';
import { buildPlist, parsePlist, type PlistDict } from './plist';

export const USBMUXD_SOCKET = '/var/run/usbmuxd';
export const USBMUX_HEADER_BYTES = 16;
const PROTOCOL_VERSION = 1;
const MESSAGE_PLIST = 8;
const MAX_PACKET_BYTES = 4 * 1024 * 1024;

/** usbmuxd Result numbers. */
export const UsbmuxResult = { ok: 0, badCommand: 1, badDevice: 2, connectionRefused: 3 } as const;

export type UsbmuxError = Error & { name: 'UsbmuxError'; code: number | null };

export function createUsbmuxError(message: string, code: number | null = null): UsbmuxError {
  const e = new Error(message) as UsbmuxError;
  e.name = 'UsbmuxError';
  e.code = code;
  return e;
}

export function isUsbmuxError(e: unknown): e is UsbmuxError {
  return e instanceof Error && e.name === 'UsbmuxError' && 'code' in e;
}

export interface UsbDevice {
  deviceId: number;
  serialNumber: string;
  connectionType: string;
}

export function toNetworkPort(port: number): number {
  return ((port & 0xff) << 8) | ((port >> 8) & 0xff);
}

export function encodeUsbmuxPacket(tag: number, xml: string): Uint8Array {
  const body = Buffer.from(xml, 'utf8');
  const out = Buffer.alloc(USBMUX_HEADER_BYTES + body.length);
  out.writeUInt32LE(out.length, 0);
  out.writeUInt32LE(PROTOCOL_VERSION, 4);
  out.writeUInt32LE(MESSAGE_PLIST, 8);
  out.writeUInt32LE(tag, 12);
  body.copy(out, USBMUX_HEADER_BYTES);
  return out;
}

/** Decode one packet at the start of `buf`, or null if it is not complete yet. */
export function decodeUsbmuxPacket(
  buf: Uint8Array,
): { tag: number; xml: string; totalLength: number } | null {
  if (buf.length < USBMUX_HEADER_BYTES) return null;
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  const total = b.readUInt32LE(0);
  if (total < USBMUX_HEADER_BYTES || total > MAX_PACKET_BYTES) {
    throw createUsbmuxError(`usbmux: bad packet length ${String(total)}`);
  }
  if (b.readUInt32LE(8) !== MESSAGE_PLIST) {
    throw createUsbmuxError(`usbmux: unsupported message type ${String(b.readUInt32LE(8))}`);
  }
  if (buf.length < total) return null;
  return {
    tag: b.readUInt32LE(12),
    xml: b.subarray(USBMUX_HEADER_BYTES, total).toString('utf8'),
    totalLength: total,
  };
}

function toDevice(entry: unknown): UsbDevice | null {
  if (typeof entry !== 'object' || entry === null) return null;
  const e = entry as PlistDict;
  const props = (e['Properties'] ?? {}) as PlistDict;
  const id = e['DeviceID'] ?? props['DeviceID'];
  if (typeof id !== 'number') return null;
  return {
    deviceId: id,
    serialNumber: typeof props['SerialNumber'] === 'string' ? props['SerialNumber'] : '',
    connectionType: typeof props['ConnectionType'] === 'string' ? props['ConnectionType'] : '',
  };
}

export interface UsbmuxOptions {
  socketPath?: string;
  /** Per-request timeout (connecting to usbmuxd + waiting for the reply). */
  timeoutMs?: number;
}

export interface ListenHandlers {
  onAttach(d: UsbDevice): void;
  onDetach(deviceId: number): void;
  /** The Listen connection ended (usbmuxd restarted or went away). */
  onClose?(err?: Error): void;
}
/** One request/reply exchange on a fresh connection (the socket may then be handed over). */
type Exchange = {
  buf: Buffer;
  readonly sock: net.Socket;
};

function createExchange(sock: net.Socket): Exchange {
  const self: Exchange = {
    buf: Buffer.alloc(0),
    sock,
  };
  return self;
}

/** Wait for one packet. Leftover bytes after it stay in `rest`. */
function readPacketExchange(self: Exchange, timeoutMs: number): Promise<PlistDict> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => done(createUsbmuxError('usbmux: reply timeout')), timeoutMs);
    const done = (err: Error | null, v?: PlistDict) => {
      clearTimeout(timer);
      self.sock.off('data', onData);
      self.sock.off('error', onErr);
      self.sock.off('close', onClose);
      if (err) reject(err);
      else resolve(v!);
    };
    const tryParse = () => {
      try {
        const pkt = decodeUsbmuxPacket(self.buf);
        if (!pkt) return;
        self.buf = self.buf.subarray(pkt.totalLength);
        // Stop the flow so bytes after the reply are not emitted before the caller attaches.
        self.sock.pause();
        done(null, parsePlist(pkt.xml) as PlistDict);
      } catch (e) {
        done(e instanceof Error ? e : createUsbmuxError(String(e)));
      }
    };
    const onData = (c: Buffer) => {
      self.buf = Buffer.concat([self.buf, c]);
      tryParse();
    };
    const onErr = (e: Error) => done(createUsbmuxError(`usbmux: ${e.message}`));
    const onClose = () => done(createUsbmuxError('usbmux: connection closed before reply'));
    self.sock.on('data', onData);
    self.sock.on('error', onErr);
    self.sock.on('close', onClose);
    self.sock.resume();
    tryParse();
  });
}

/** Bytes received after the last parsed packet. */
function takeRestExchange(self: Exchange): Buffer {
  const r = self.buf;
  self.buf = Buffer.alloc(0);
  return r;
}

function assertOkReply(reply: PlistDict, what: string): void {
  const n = reply['Number'];
  if (reply['MessageType'] !== 'Result' || typeof n !== 'number') {
    throw createUsbmuxError(`usbmux: unexpected reply to ${what}`);
  }
  if (n !== UsbmuxResult.ok) throw createUsbmuxError(`usbmux: ${what} failed (Result ${n})`, n);
}
export type UsbmuxClient = {
  readonly socketPath: string;
  readonly timeoutMs: number;
  tag: number;
  listDevices(): Promise<UsbDevice[]>;
  listen(h: ListenHandlers): Promise<{ close(): void }>;
  connect(deviceId: number, port: number): Promise<net.Socket>;
};

export function createUsbmuxClient(opts: UsbmuxOptions = {}): UsbmuxClient {
  const self: UsbmuxClient = {
    socketPath: opts.socketPath ?? USBMUXD_SOCKET,
    timeoutMs: opts.timeoutMs ?? 3000,
    tag: 1,
    listDevices: () => listDevicesUsbmuxClient(self),
    listen: (h) => listenUsbmuxClient(self, h),
    connect: (deviceId, port) => connectUsbmuxClient(self, deviceId, port),
  };
  return self;
}

function requestUsbmuxClient(
  self: UsbmuxClient,
  body: PlistDict,
): Promise<{ ex: Exchange; reply: PlistDict }> {
  return new Promise((resolve, reject) => {
    const sock = net.connect(self.socketPath);
    const timer = setTimeout(() => {
      sock.destroy();
      reject(createUsbmuxError('usbmux: connect timeout'));
    }, self.timeoutMs);
    sock.once('error', (e) => {
      clearTimeout(timer);
      reject(createUsbmuxError(`usbmux: cannot reach ${self.socketPath}: ${e.message}`));
    });
    sock.once('connect', () => {
      clearTimeout(timer);
      sock.removeAllListeners('error');
      const msg: PlistDict = {
        ClientVersionString: 'render-riff-usbmux-1',
        ProgName: 'render-riff',
        kLibUSBMuxVersion: 3,
        ...body,
      };
      sock.write(encodeUsbmuxPacket(self.tag++, buildPlist(msg)));
      const ex = createExchange(sock);
      readPacketExchange(ex, self.timeoutMs).then(
        (reply) => resolve({ ex, reply }),
        (e: unknown) => {
          sock.destroy();
          reject(e);
        },
      );
    });
  });
}

/** Devices attached over USB right now (network-paired entries are filtered out). */
export async function listDevicesUsbmuxClient(self: UsbmuxClient): Promise<UsbDevice[]> {
  const { ex, reply } = await requestUsbmuxClient(self, { MessageType: 'ListDevices' });
  ex.sock.destroy();
  const list = reply['DeviceList'];
  if (!Array.isArray(list)) throw createUsbmuxError('usbmux: ListDevices reply has no DeviceList');
  return list.map(toDevice).filter((d): d is UsbDevice => d !== null && d.connectionType === 'USB');
}

/** Subscribe to attach / detach events (USB only). Current devices arrive as attaches first. */
export async function listenUsbmuxClient(
  self: UsbmuxClient,
  h: ListenHandlers,
): Promise<{ close(): void }> {
  const { ex, reply } = await requestUsbmuxClient(self, { MessageType: 'Listen' });
  try {
    assertOkReply(reply, 'Listen');
  } catch (e) {
    ex.sock.destroy();
    throw e;
  }
  const sock = ex.sock;
  let buf = takeRestExchange(ex);
  let closed = false;
  const usbIds = new Set<number>();
  const drain = () => {
    for (;;) {
      const pkt = decodeUsbmuxPacket(buf);
      if (!pkt) return;
      buf = buf.subarray(pkt.totalLength);
      const ev = parsePlist(pkt.xml) as PlistDict;
      if (ev['MessageType'] === 'Attached') {
        const d = toDevice(ev);
        if (d && d.connectionType === 'USB') {
          usbIds.add(d.deviceId);
          h.onAttach(d);
        }
      } else if (ev['MessageType'] === 'Detached' && typeof ev['DeviceID'] === 'number') {
        if (usbIds.delete(ev['DeviceID'])) h.onDetach(ev['DeviceID']);
      }
    }
  };
  let lastErr: Error | undefined;
  sock.on('data', (c: Buffer) => {
    buf = Buffer.concat([buf, c]);
    try {
      drain();
    } catch (e) {
      lastErr = e instanceof Error ? e : new Error(String(e));
      sock.destroy();
    }
  });
  sock.on('error', (e) => (lastErr = e));
  sock.on('close', () => {
    if (!closed) h.onClose?.(lastErr);
  });
  sock.resume();
  try {
    drain();
  } catch (e) {
    // Garbage that arrived together with the Listen Result: do not leak the socket (the
    // watcher retries every couple of seconds).
    closed = true;
    sock.destroy();
    throw e;
  }
  return {
    close() {
      closed = true;
      sock.destroy();
    },
  };
}

/**
 * Open a TCP connection to `port` on the device. Resolves with the socket, which from then on
 * carries the device's raw byte stream (bytes that arrived with the Result are pushed back).
 * The socket is returned **paused**: attach listeners, then call `resume()`.
 */
export async function connectUsbmuxClient(
  self: UsbmuxClient,
  deviceId: number,
  port: number,
): Promise<net.Socket> {
  const { ex, reply } = await requestUsbmuxClient(self, {
    MessageType: 'Connect',
    DeviceID: deviceId,
    PortNumber: toNetworkPort(port),
  });
  try {
    assertOkReply(reply, 'Connect');
  } catch (e) {
    ex.sock.destroy();
    throw e;
  }
  const rest = takeRestExchange(ex);
  if (rest.length > 0) ex.sock.unshift(rest);
  return ex.sock;
}
