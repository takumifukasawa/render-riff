// Test double for /var/run/usbmuxd: a unix-socket server speaking the plist protocol (v1).
// Connect {DeviceID, PortNumber} pipes the client socket to 127.0.0.1:<port> when the device
// is "attached", mimicking usbmuxd's raw TCP tunnel to the device.
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPlist, parsePlist, type PlistDict } from '../plist';
import { USBMUX_HEADER_BYTES, decodeUsbmuxPacket, encodeUsbmuxPacket } from '../usbmux';

export interface FakeDevice {
  deviceId: number;
  serialNumber: string;
  connectionType?: string;
  /** Forward device ports to this host (default 127.0.0.1). */
  host?: string;
  /** Map a device port to a local port (default: same number). */
  portMap?: Record<number, number>;
}

export interface FakeUsbmuxd {
  socketPath: string;
  attach(d: FakeDevice): void;
  detach(deviceId: number): void;
  /** Requests received, in order (MessageType + fields). */
  requests: PlistDict[];
  /** Send a raw extra chunk right after a successful Connect result (tests the hand-over). */
  sendAfterConnect: Uint8Array | null;
  close(): Promise<void>;
}

function deviceEntry(d: FakeDevice): PlistDict {
  return {
    DeviceID: d.deviceId,
    MessageType: 'Attached',
    Properties: {
      ConnectionType: d.connectionType ?? 'USB',
      DeviceID: d.deviceId,
      SerialNumber: d.serialNumber,
      ProductID: 4776,
    },
  };
}

/** `socketPath`: reuse a path (simulate a daemon restart); the caller owns its directory. */
export async function startFakeUsbmuxd(reusePath?: string): Promise<FakeUsbmuxd> {
  const dir = reusePath ? null : mkdtempSync(join(tmpdir(), 'rrmux-'));
  const socketPath = reusePath ?? join(dir!, 'usbmuxd');
  const devices = new Map<number, FakeDevice>();
  const listeners = new Set<net.Socket>();
  const sockets = new Set<net.Socket>();
  const fake: FakeUsbmuxd = {
    socketPath,
    requests: [],
    sendAfterConnect: null,
    attach(d) {
      devices.set(d.deviceId, d);
      for (const s of listeners) s.write(encodeUsbmuxPacket(0, buildPlist(deviceEntry(d))));
    },
    detach(id) {
      devices.delete(id);
      for (const s of listeners) {
        s.write(encodeUsbmuxPacket(0, buildPlist({ DeviceID: id, MessageType: 'Detached' })));
      }
    },
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise<void>((r) => server.close(() => r()));
      if (dir) rmSync(dir, { recursive: true, force: true });
      else rmSync(socketPath, { force: true });
    },
  };

  const server = net.createServer((sock) => {
    sockets.add(sock);
    sock.on('close', () => {
      sockets.delete(sock);
      listeners.delete(sock);
    });
    sock.on('error', () => {});
    let buf = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= USBMUX_HEADER_BYTES) {
        const pkt = decodeUsbmuxPacket(buf);
        if (!pkt) break;
        buf = buf.subarray(pkt.totalLength);
        const req = parsePlist(pkt.xml) as PlistDict;
        fake.requests.push(req);
        const reply = (body: PlistDict) =>
          sock.write(encodeUsbmuxPacket(pkt.tag, buildPlist(body)));
        switch (req['MessageType']) {
          case 'ListDevices':
            reply({ DeviceList: [...devices.values()].map(deviceEntry) });
            break;
          case 'Listen':
            reply({ MessageType: 'Result', Number: 0 });
            listeners.add(sock);
            for (const d of devices.values()) {
              sock.write(encodeUsbmuxPacket(0, buildPlist(deviceEntry(d))));
            }
            break;
          case 'Connect': {
            const d = devices.get(req['DeviceID'] as number);
            if (!d) {
              reply({ MessageType: 'Result', Number: 2 });
              break;
            }
            const be = req['PortNumber'] as number;
            const devicePort = ((be & 0xff) << 8) | ((be >> 8) & 0xff);
            const localPort = d.portMap?.[devicePort] ?? devicePort;
            sock.off('data', onData);
            sock.pause();
            const up = net.connect(localPort, d.host ?? '127.0.0.1');
            up.once('connect', () => {
              reply({ MessageType: 'Result', Number: 0 });
              if (fake.sendAfterConnect) sock.write(fake.sendAfterConnect);
              if (buf.length > 0) up.write(buf);
              sock.pipe(up);
              up.pipe(sock);
              sock.resume();
            });
            up.once('error', () => {
              reply({ MessageType: 'Result', Number: 3 });
              sock.end();
            });
            sock.on('close', () => up.destroy());
            up.on('close', () => sock.destroy());
            return;
          }
          default:
            reply({ MessageType: 'Result', Number: 1 });
        }
      }
    };
    sock.on('data', onData);
  });
  await new Promise<void>((r) => server.listen(socketPath, r));
  return fake;
}
