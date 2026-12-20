import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildPlist, parsePlist } from './plist';
import { startFakeUsbmuxd, type FakeUsbmuxd } from './testing/fake-usbmuxd';
import {
  UsbmuxClient,
  createUsbmuxError,
  isUsbmuxError,
  decodeUsbmuxPacket,
  encodeUsbmuxPacket,
  toNetworkPort,
  type UsbDevice,
  createUsbmuxClient,
} from './usbmux';

function until(cond: () => boolean, ms = 2000): Promise<void> {
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (cond()) resolve();
      else if (Date.now() - t0 > ms) reject(new Error('timeout'));
      else setTimeout(tick, 5);
    };
    tick();
  });
}

describe('usbmux packets', () => {
  it('encodes the 16-byte LE header (length, version 1, type 8 = plist, tag) + XML', () => {
    const xml = buildPlist({ MessageType: 'ListDevices' });
    const pkt = encodeUsbmuxPacket(5, xml);
    const dv = new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength);
    expect(dv.getUint32(0, true)).toBe(pkt.length);
    expect(dv.getUint32(4, true)).toBe(1);
    expect(dv.getUint32(8, true)).toBe(8);
    expect(dv.getUint32(12, true)).toBe(5);
    const back = decodeUsbmuxPacket(pkt);
    expect(back?.tag).toBe(5);
    expect(parsePlist(back!.xml)).toEqual({ MessageType: 'ListDevices' });
    expect(decodeUsbmuxPacket(pkt.subarray(0, pkt.length - 1))).toBeNull();
  });

  it('PortNumber is the port in network byte order read as a little-endian u16', () => {
    expect(toNetworkPort(47800)).toBe(0xb8ba); // 47800 = 0xbab8
    expect(toNetworkPort(62078)).toBe(0x7ef2); // lockdownd 0xf27e
  });
});

describe('UsbmuxClient against a fake usbmuxd', () => {
  let mux: FakeUsbmuxd;
  let client: UsbmuxClient;
  beforeEach(async () => {
    mux = await startFakeUsbmuxd();
    client = createUsbmuxClient({ socketPath: mux.socketPath, timeoutMs: 1000 });
  });
  afterEach(async () => {
    await mux.close();
  });

  it('ListDevices returns attached USB devices (network-attached ones filtered)', async () => {
    mux.attach({ deviceId: 3, serialNumber: 'AAAA' });
    mux.attach({ deviceId: 4, serialNumber: 'BBBB', connectionType: 'Network' });
    const list = await client.listDevices();
    expect(list).toEqual([{ deviceId: 3, serialNumber: 'AAAA', connectionType: 'USB' }]);
    expect(mux.requests[0]).toMatchObject({
      MessageType: 'ListDevices',
      ProgName: 'render-riff',
      ClientVersionString: expect.any(String),
    });
  });

  it('Listen reports current devices, then attach and detach events', async () => {
    mux.attach({ deviceId: 1, serialNumber: 'ONE' });
    const attached: UsbDevice[] = [];
    const detached: number[] = [];
    const sub = await client.listen({
      onAttach: (d) => attached.push(d),
      onDetach: (id) => detached.push(id),
    });
    await until(() => attached.length === 1);
    mux.attach({ deviceId: 2, serialNumber: 'TWO' });
    await until(() => attached.length === 2);
    mux.detach(1);
    await until(() => detached.length === 1);
    expect(attached.map((d) => d.deviceId)).toEqual([1, 2]);
    expect(detached).toEqual([1]);
    sub.close();
  });

  it('Listen rejects and closes the socket when garbage arrives with the Result', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rrmux-bad-'));
    const path = join(dir, 'usbmuxd');
    let serverSideClosed = false;
    const server = net.createServer((sock) => {
      sock.on('error', () => {});
      sock.on('close', () => (serverSideClosed = true));
      sock.once('data', (d) => {
        const pkt = decodeUsbmuxPacket(d)!;
        const ok = encodeUsbmuxPacket(pkt.tag, buildPlist({ MessageType: 'Result', Number: 0 }));
        const bad = Buffer.alloc(16);
        bad.writeUInt32LE(0xffffffff, 0); // absurd packet length
        sock.write(Buffer.concat([ok, bad]));
      });
    });
    await new Promise<void>((r) => server.listen(path, r));
    try {
      const c = createUsbmuxClient({ socketPath: path, timeoutMs: 1000 });
      await expect(
        c.listen({ onAttach: () => {}, onDetach: () => {}, onClose: () => {} }),
      ).rejects.toThrow(/bad packet length/);
      await until(() => serverSideClosed);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('Listen reports the daemon going away via onClose', async () => {
    let closed = false;
    await client.listen({ onAttach: () => {}, onDetach: () => {}, onClose: () => (closed = true) });
    await mux.close();
    await until(() => closed);
    mux = await startFakeUsbmuxd(); // afterEach closes it
  });

  it('Connect turns the socket into a raw pipe to the device port, keeping early bytes', async () => {
    const echo = net.createServer((s) => s.pipe(s));
    await new Promise<void>((r) => echo.listen(0, '127.0.0.1', r));
    const port = (echo.address() as net.AddressInfo).port;
    mux.attach({ deviceId: 9, serialNumber: 'NINE' });
    // Bytes the "device" sends in the same chunk as the Result must not be lost.
    mux.sendAfterConnect = Buffer.from('early:');
    const sock = await client.connect(9, port);
    expect(mux.requests.at(-1)).toMatchObject({
      MessageType: 'Connect',
      DeviceID: 9,
      PortNumber: toNetworkPort(port),
    });
    let got = '';
    sock.on('data', (c: Buffer) => (got += c.toString()));
    sock.resume();
    sock.write('hello');
    await until(() => got === 'early:hello');
    sock.destroy();
    await new Promise<void>((r) => echo.close(() => r()));
  });

  it('Connect fails with UsbmuxError when the device port does not answer or the device is gone', async () => {
    mux.attach({ deviceId: 9, serialNumber: 'NINE' });
    const closed = net.createServer();
    await new Promise<void>((r) => closed.listen(0, '127.0.0.1', r));
    const port = (closed.address() as net.AddressInfo).port;
    await new Promise<void>((r) => closed.close(() => r()));
    await expect(client.connect(9, port)).rejects.toMatchObject({ name: 'UsbmuxError', code: 3 });
    await expect(client.connect(42, port)).rejects.toMatchObject({ name: 'UsbmuxError' });
  });

  it('fails fast when usbmuxd is not there', async () => {
    const c = createUsbmuxClient({ socketPath: `${mux.socketPath}.missing`, timeoutMs: 500 });
    await expect(c.listDevices()).rejects.toThrow(/usbmux/);
  });
});

describe('UsbmuxError', () => {
  it('factory fields, name, stack and guard', () => {
    const e = createUsbmuxError('usbmux: x', 3);
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe('UsbmuxError');
    expect(e.message).toBe('usbmux: x');
    expect(e.code).toBe(3);
    expect(typeof e.stack).toBe('string');
    expect(isUsbmuxError(e)).toBe(true);
    expect(createUsbmuxError('y').code).toBeNull();
    expect(isUsbmuxError(new Error('x'))).toBe(false);
    expect(isUsbmuxError(null)).toBe(false);
  });

  it('structured clone drops the custom name, so the guard is false on a clone', () => {
    const c = structuredClone(createUsbmuxError('usbmux: x', 3));
    expect(c.message).toBe('usbmux: x');
    expect(isUsbmuxError(c)).toBe(false);
  });
});
