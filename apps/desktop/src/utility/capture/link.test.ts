import net from 'node:net';
import type { Duplex } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { encodeControlMessage } from '@render-riff/frame-format';
import { tcpOpener, createSocketLink } from './link';
import { until } from './testing/fake-link';

describe('SocketLink.closeAfterFlush', () => {
  it('delivers a pending write before the socket goes away (close() would discard it)', async () => {
    const received: Buffer[] = [];
    let peerEnded = false;
    const server = net.createServer((c) => {
      c.pause(); // slow reader: the writer's data stays queued
      c.on('data', (d: Buffer) => received.push(d));
      c.on('end', () => (peerEnded = true));
      c.on('error', () => {});
      setTimeout(() => c.resume(), 100);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as net.AddressInfo).port;
    try {
      const link = createSocketLink('wifi', 'x', tcpOpener('127.0.0.1', port));
      await link.connect();
      const big = new Uint8Array(4 * 1024 * 1024);
      link.send(big);
      const stop = encodeControlMessage({ kind: 'stop' });
      link.send(stop);
      let closes = 0;
      link.onClose(() => closes++);
      link.closeAfterFlush(3000);
      expect(closes).toBe(1);
      await until(() => peerEnded, 4000, 'peer sees end');
      const total = Buffer.concat(received);
      expect(total.length).toBe(big.length + stop.length);
      expect(total.subarray(total.length - stop.length)).toEqual(Buffer.from(stop));
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('destroys the socket after the timeout when the peer never reads', async () => {
    const conns: net.Socket[] = [];
    const server = net.createServer((c) => {
      conns.push(c);
      c.pause();
      c.on('error', () => {});
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as net.AddressInfo).port;
    try {
      let sock: Duplex | null = null;
      const open = async () => (sock = await tcpOpener('127.0.0.1', port)());
      const link = createSocketLink('wifi', 'x', open);
      await link.connect();
      link.send(new Uint8Array(32 * 1024 * 1024));
      link.closeAfterFlush(100);
      expect(sock!.destroyed).toBe(false);
      await until(() => sock!.destroyed, 3000, 'socket destroyed after the bound');
    } finally {
      for (const c of conns) c.destroy();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
