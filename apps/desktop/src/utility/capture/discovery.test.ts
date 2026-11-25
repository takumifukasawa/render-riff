import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { UsbWatcher, dialAddress, dialAddresses } from './discovery';
import { until } from './testing/fake-link';
import { startFakeUsbmuxd, type FakeUsbmuxd } from './testing/fake-usbmuxd';
import { UsbmuxClient } from './usbmux';

describe('dialAddresses', () => {
  const svc = (addresses: string[]) => ({ name: 'p', host: 'p.local', port: 1, addresses });
  it('orders routable IPv4, link-local IPv4, IPv6, link-local IPv6', () => {
    expect(dialAddresses(svc(['fe80::1', '2001:db8::1', '169.254.3.4', '192.168.1.5']))).toEqual([
      '192.168.1.5',
      '169.254.3.4',
      '2001:db8::1',
      'fe80::1',
    ]);
  });
  it('falls back to the host name and removes duplicates', () => {
    expect(dialAddress(svc([]))).toBe('p.local');
    expect(dialAddresses(svc(['10.0.0.1', '10.0.0.1']))).toEqual(['10.0.0.1']);
  });
});

describe('UsbWatcher', () => {
  let mux: FakeUsbmuxd | null = null;
  afterEach(async () => {
    await mux?.close();
    mux = null;
  });

  it('tracks attach/detach, clears on daemon loss and re-subscribes when it comes back', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rrw-'));
    const path = join(dir, 'usbmuxd');
    mux = await startFakeUsbmuxd(path);
    let changes = 0;
    const w = new UsbWatcher(new UsbmuxClient({ socketPath: path }), () => changes++, 20);
    w.start();
    mux.attach({ deviceId: 4, serialNumber: 'S' });
    await until(() => w.list().length === 1);
    mux.attach({ deviceId: 5, serialNumber: 'T' });
    mux.detach(4);
    await until(
      () =>
        w
          .list()
          .map((d) => d.deviceId)
          .join() === '5',
    );
    await mux.close(); // daemon restart: devices cleared
    await until(() => w.list().length === 0);
    mux = await startFakeUsbmuxd(path);
    mux.attach({ deviceId: 6, serialNumber: 'U' });
    await until(
      () =>
        w
          .list()
          .map((d) => d.deviceId)
          .join() === '6',
      2000,
      're-subscribe',
    );
    expect(changes).toBeGreaterThanOrEqual(5);
    w.stop();
    await mux.close();
    mux = null;
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps retrying quietly when usbmuxd is missing', async () => {
    const w = new UsbWatcher(
      new UsbmuxClient({ socketPath: '/nonexistent/usbmuxd' }),
      () => {},
      10,
    );
    w.start();
    await new Promise((r) => setTimeout(r, 50));
    expect(w.list()).toEqual([]);
    w.stop();
  });
});
