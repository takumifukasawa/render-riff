/**
 * CaptureLink: one byte pipe to the device, framed with the frame-format MessageReader.
 * Both transports (TCP over Wi-Fi/LAN, usbmux over USB) end up as a Node socket, so a single
 * implementation wraps a socket opener.
 */
import net from 'node:net';
import type { Duplex } from 'node:stream';
import {
  createMessageReader,
  pushMessageReader,
  type MessageReader,
  type RawMessage,
} from '@render-riff/frame-format';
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
export type SocketLink = CaptureLink & {
  sock: Duplex | null;
  readonly reader: MessageReader;
  msgCbs: ((m: RawMessage) => void)[];
  closeCbs: ((err?: Error) => void)[];
  ended: boolean;
  readonly kind: LinkKind;
  readonly endpoint: string;
  readonly open: SocketOpener;
  connect(): Promise<void>;
  send(bytes: Uint8Array): void;
  close(err?: Error): void;
  closeAfterFlush(timeoutMs?: number): void;
  onMessage(cb: (m: RawMessage) => void): void;
  onClose(cb: (err?: Error) => void): void;
};

export function createSocketLink(kind: LinkKind, endpoint: string, open: SocketOpener): SocketLink {
  const self: SocketLink = {
    sock: null,
    reader: createMessageReader(),
    msgCbs: [],
    closeCbs: [],
    ended: false,
    kind,
    endpoint,
    open,
    connect: () => connectSocketLink(self),
    send: (bytes) => sendSocketLink(self, bytes),
    close: (err) => closeSocketLink(self, err),
    closeAfterFlush: (timeoutMs) => closeAfterFlushSocketLink(self, timeoutMs),
    onMessage: (cb) => onMessageSocketLink(self, cb),
    onClose: (cb) => onCloseSocketLink(self, cb),
  };
  return self;
}

export async function connectSocketLink(self: SocketLink): Promise<void> {
  const sock = await self.open();
  if (self.ended) {
    sock.destroy();
    throw new Error('link closed while connecting');
  }
  self.sock = sock;
  sock.on('data', (chunk: Buffer) => {
    let msgs: RawMessage[];
    try {
      msgs = pushMessageReader(self.reader, chunk);
    } catch (e) {
      closeSocketLink(self, e instanceof Error ? e : new Error(String(e)));
      return;
    }
    for (const m of msgs) {
      if (self.ended) return;
      for (const cb of self.msgCbs) cb(m);
    }
  });
  sock.on('error', (e) => closeSocketLink(self, e));
  sock.on('close', () => closeSocketLink(self));
  sock.on('end', () => closeSocketLink(self));
  sock.resume();
}

export function sendSocketLink(self: SocketLink, bytes: Uint8Array): void {
  if (!self.ended && self.sock) self.sock.write(bytes);
}

export function closeSocketLink(self: SocketLink, err?: Error): void {
  if (self.ended) return;
  self.ended = true;
  self.sock?.destroy();
  if (self.sock) for (const cb of self.closeCbs) cb(err);
  self.msgCbs = [];
  self.closeCbs = [];
}

export function closeAfterFlushSocketLink(self: SocketLink, timeoutMs = 500): void {
  const sock = self.sock;
  if (self.ended || !sock) {
    closeSocketLink(self);
    return;
  }
  self.ended = true;
  // end() flushes what was written, then FIN; the timer bounds a peer that never closes.
  const timer = setTimeout(() => sock.destroy(), timeoutMs);
  timer.unref?.();
  sock.once('close', () => clearTimeout(timer));
  sock.on('data', () => {}); // keep draining so the peer's FIN / close can complete
  sock.end();
  for (const cb of self.closeCbs) cb();
  self.msgCbs = [];
  self.closeCbs = [];
}

export function onMessageSocketLink(self: SocketLink, cb: (m: RawMessage) => void): void {
  self.msgCbs.push(cb);
}

export function onCloseSocketLink(self: SocketLink, cb: (err?: Error) => void): void {
  self.closeCbs.push(cb);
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
    create: () => createSocketLink('wifi', endpoint, tcpOpener(host, port)),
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
    create: () => createSocketLink('usb', endpoint, usbmuxOpener(mux, deviceId, port)),
  };
}
