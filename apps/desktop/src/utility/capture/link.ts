/**
 * CaptureLink: one byte pipe to the device, framed with the frame-format MessageReader.
 * Both transports (TCP over Wi-Fi/LAN, usbmux over USB) end up as a Node socket, so a single
 * implementation wraps a socket opener.
 */
import net from 'node:net';
import type { Duplex } from 'node:stream';
import { createMessageReader, pushMessageReader, type RawMessage } from '@render-riff/frame-format';
import type { LinkKind } from '../../shared/capture';
import type { UsbmuxClient } from './usbmux';

export interface CaptureLink {
  readonly kind: LinkKind;
  /** e.g. `usb:3:47800`, `192.168.1.5:47800`. */
  readonly endpoint: string;
  /** Resolves once the pipe is open; rejects if it cannot be opened. */
  connect(): Promise<void>;
  send(bytes: Uint8Array): void;
  close(err?: Error): void;
  /**
   * Close after already-written bytes (the `stop` message) had a chance to leave: half-close the
   * socket and destroy it after at most `timeoutMs`. Behaves like close() as seen by callers.
   */
  closeAfterFlush?(timeoutMs?: number): void;
  onMessage(cb: (m: RawMessage) => void): void;
  /** Fires once when an opened link ends (remote close, error, framing error or close()). */
  onClose(cb: (err?: Error) => void): void;
}

/** How to make one link; `resolve(target)` returns these in preference order. */
export interface LinkSpec {
  kind: LinkKind;
  endpoint: string;
  create(): CaptureLink;
}

/** A socket opener: returns a connected (possibly paused) duplex stream. */
export type SocketOpener = () => Promise<Duplex>;

export class SocketLink implements CaptureLink {
  private sock: Duplex | null = null;
  private readonly reader = createMessageReader();
  private msgCbs: ((m: RawMessage) => void)[] = [];
  private closeCbs: ((err?: Error) => void)[] = [];
  private ended = false;

  constructor(
    readonly kind: LinkKind,
    readonly endpoint: string,
    private readonly open: SocketOpener,
  ) {}

  async connect(): Promise<void> {
    const sock = await this.open();
    if (this.ended) {
      sock.destroy();
      throw new Error('link closed while connecting');
    }
    this.sock = sock;
    sock.on('data', (chunk: Buffer) => {
      let msgs: RawMessage[];
      try {
        msgs = pushMessageReader(this.reader, chunk);
      } catch (e) {
        this.close(e instanceof Error ? e : new Error(String(e)));
        return;
      }
      for (const m of msgs) {
        if (this.ended) return;
        for (const cb of this.msgCbs) cb(m);
      }
    });
    sock.on('error', (e) => this.close(e));
    sock.on('close', () => this.close());
    sock.on('end', () => this.close());
    sock.resume();
  }

  send(bytes: Uint8Array): void {
    if (!this.ended && this.sock) this.sock.write(bytes);
  }

  close(err?: Error): void {
    if (this.ended) return;
    this.ended = true;
    this.sock?.destroy();
    if (this.sock) for (const cb of this.closeCbs) cb(err);
    this.msgCbs = [];
    this.closeCbs = [];
  }

  closeAfterFlush(timeoutMs = 500): void {
    const sock = this.sock;
    if (this.ended || !sock) {
      this.close();
      return;
    }
    this.ended = true;
    // end() flushes what was written, then FIN; the timer bounds a peer that never closes.
    const timer = setTimeout(() => sock.destroy(), timeoutMs);
    timer.unref?.();
    sock.once('close', () => clearTimeout(timer));
    sock.on('data', () => {}); // keep draining so the peer's FIN / close can complete
    sock.end();
    for (const cb of this.closeCbs) cb();
    this.msgCbs = [];
    this.closeCbs = [];
  }

  onMessage(cb: (m: RawMessage) => void): void {
    this.msgCbs.push(cb);
  }

  onClose(cb: (err?: Error) => void): void {
    this.closeCbs.push(cb);
  }
}

/** Plain TCP (Wi-Fi / LAN / localhost) with a connect timeout. */
export function tcpOpener(host: string, port: number, timeoutMs = 2000): SocketOpener {
  return () =>
    new Promise((resolve, reject) => {
      const sock = net.connect({ host, port });
      sock.setNoDelay(true);
      const timer = setTimeout(() => {
        sock.destroy();
        reject(new Error(`connect ${host}:${port} timed out`));
      }, timeoutMs);
      sock.once('connect', () => {
        clearTimeout(timer);
        sock.removeAllListeners('error');
        sock.pause();
        resolve(sock);
      });
      sock.once('error', (e) => {
        clearTimeout(timer);
        reject(e);
      });
    });
}

/** TCP to a device port tunnelled through usbmuxd. Fails if the port does not answer. */
export function usbmuxOpener(
  mux: Pick<UsbmuxClient, 'connect'>,
  deviceId: number,
  port: number,
): SocketOpener {
  return async () => {
    const sock = await mux.connect(deviceId, port);
    sock.setNoDelay(true);
    return sock;
  };
}

export function tcpLinkSpec(host: string, port: number): LinkSpec {
  const endpoint = host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`;
  return {
    kind: 'wifi',
    endpoint,
    create: () => new SocketLink('wifi', endpoint, tcpOpener(host, port)),
  };
}

export function usbLinkSpec(
  mux: Pick<UsbmuxClient, 'connect'>,
  deviceId: number,
  port: number,
): LinkSpec {
  const endpoint = `usb:${deviceId}:${port}`;
  return {
    kind: 'usb',
    endpoint,
    create: () => new SocketLink('usb', endpoint, usbmuxOpener(mux, deviceId, port)),
  };
}
