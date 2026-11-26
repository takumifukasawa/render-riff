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
  it('prefers routable IPv4, then routable IPv6; drops link-local when a routable address exists', () => {
    expect(dialAddresses(svc(['fe80::1', '2001:db8::1', '169.254.3.4', '192.168.1.5']))).toEqual([
      '192.168.1.5',
      '2001:db8::1',
    ]);
  });
  it('real S08 record: Wi-Fi 172.x plus IPv6 link-local picks the Wi-Fi IPv4', () => {
    expect(dialAddresses(svc(['fe80::14b2:f782:764b:29a1', '192.0.2.10']))).toEqual([
      '192.0.2.10',
    ]);
  });
  it('cable link-local v4 never beats Wi-Fi, in any arrival order', () => {
    const a = dialAddresses(svc(['169.254.224.9', '192.0.2.10', '10.0.0.7']));
    const b = dialAddresses(svc(['10.0.0.7', '192.0.2.10', '169.254.224.9']));
    expect(a).toEqual(['10.0.0.7', '192.0.2.10']);
    expect(b).toEqual(a);
  });
  it('keeps link-local IPv4 only as a last resort, and never offers a scope-less fe80', () => {
    expect(dialAddresses(svc(['fe80::1', '169.254.3.4']))).toEqual(['169.254.3.4']);
    expect(dialAddresses(svc(['fe80::1']))).toEqual(['p.local']);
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
