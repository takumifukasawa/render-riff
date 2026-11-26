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

export class UsbmuxError extends Error {
  override readonly name = 'UsbmuxError';
  constructor(
    message: string,
    readonly code: number | null = null,
  ) {
    super(message);
  }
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
    throw new UsbmuxError(`usbmux: bad packet length ${String(total)}`);
  }
  if (b.readUInt32LE(8) !== MESSAGE_PLIST) {
    throw new UsbmuxError(`usbmux: unsupported message type ${String(b.readUInt32LE(8))}`);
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
class Exchange {
  private buf: Buffer = Buffer.alloc(0);
  constructor(readonly sock: net.Socket) {}

  /** Wait for one packet. Leftover bytes after it stay in `rest`. */
  readPacket(timeoutMs: number): Promise<PlistDict> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => done(new UsbmuxError('usbmux: reply timeout')), timeoutMs);
      const done = (err: Error | null, v?: PlistDict) => {
        clearTimeout(timer);
        this.sock.off('data', onData);
        this.sock.off('error', onErr);
        this.sock.off('close', onClose);
        if (err) reject(err);
        else resolve(v!);
      };
      const tryParse = () => {
        try {
          const pkt = decodeUsbmuxPacket(this.buf);
          if (!pkt) return;
          this.buf = this.buf.subarray(pkt.totalLength);
          // Stop the flow so bytes after the reply are not emitted before the caller attaches.
          this.sock.pause();
          done(null, parsePlist(pkt.xml) as PlistDict);
        } catch (e) {
          done(e instanceof Error ? e : new UsbmuxError(String(e)));
        }
      };
      const onData = (c: Buffer) => {
        this.buf = Buffer.concat([this.buf, c]);
        tryParse();
      };
      const onErr = (e: Error) => done(new UsbmuxError(`usbmux: ${e.message}`));
      const onClose = () => done(new UsbmuxError('usbmux: connection closed before reply'));
      this.sock.on('data', onData);
      this.sock.on('error', onErr);
      this.sock.on('close', onClose);
      this.sock.resume();
      tryParse();
    });
  }

  /** Bytes received after the last parsed packet. */
  takeRest(): Buffer {
    const r = this.buf;
    this.buf = Buffer.alloc(0);
    return r;
  }
}

export class UsbmuxClient {
  private readonly socketPath: string;
  private readonly timeoutMs: number;
  private tag = 1;

  constructor(opts: UsbmuxOptions = {}) {
    this.socketPath = opts.socketPath ?? USBMUXD_SOCKET;
    this.timeoutMs = opts.timeoutMs ?? 3000;
  }

  private request(body: PlistDict): Promise<{ ex: Exchange; reply: PlistDict }> {
    return new Promise((resolve, reject) => {
      const sock = net.connect(this.socketPath);
      const timer = setTimeout(() => {
        sock.destroy();
        reject(new UsbmuxError('usbmux: connect timeout'));
      }, this.timeoutMs);
      sock.once('error', (e) => {
        clearTimeout(timer);
        reject(new UsbmuxError(`usbmux: cannot reach ${this.socketPath}: ${e.message}`));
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
        sock.write(encodeUsbmuxPacket(this.tag++, buildPlist(msg)));
        const ex = new Exchange(sock);
        ex.readPacket(this.timeoutMs).then(
          (reply) => resolve({ ex, reply }),
          (e: unknown) => {
            sock.destroy();
            reject(e);
          },
        );
      });
    });
  }

  private static assertOk(reply: PlistDict, what: string): void {
    const n = reply['Number'];
    if (reply['MessageType'] !== 'Result' || typeof n !== 'number') {
      throw new UsbmuxError(`usbmux: unexpected reply to ${what}`);
    }
    if (n !== UsbmuxResult.ok) throw new UsbmuxError(`usbmux: ${what} failed (Result ${n})`, n);
  }

  /** Devices attached over USB right now (network-paired entries are filtered out). */
  async listDevices(): Promise<UsbDevice[]> {
    const { ex, reply } = await this.request({ MessageType: 'ListDevices' });
    ex.sock.destroy();
    const list = reply['DeviceList'];
    if (!Array.isArray(list)) throw new UsbmuxError('usbmux: ListDevices reply has no DeviceList');
    return list
      .map(toDevice)
      .filter((d): d is UsbDevice => d !== null && d.connectionType === 'USB');
  }

  /** Subscribe to attach / detach events (USB only). Current devices arrive as attaches first. */
  async listen(h: ListenHandlers): Promise<{ close(): void }> {
    const { ex, reply } = await this.request({ MessageType: 'Listen' });
    try {
      UsbmuxClient.assertOk(reply, 'Listen');
    } catch (e) {
      ex.sock.destroy();
      throw e;
    }
    const sock = ex.sock;
    let buf = ex.takeRest();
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
  async connect(deviceId: number, port: number): Promise<net.Socket> {
    const { ex, reply } = await this.request({
      MessageType: 'Connect',
      DeviceID: deviceId,
      PortNumber: toNetworkPort(port),
    });
    try {
      UsbmuxClient.assertOk(reply, 'Connect');
    } catch (e) {
      ex.sock.destroy();
      throw e;
    }
    const rest = ex.takeRest();
    if (rest.length > 0) ex.sock.unshift(rest);
    return ex.sock;
  }
}
