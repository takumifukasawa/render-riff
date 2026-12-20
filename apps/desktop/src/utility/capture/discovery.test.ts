import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EventEmitter } from 'node:events';
import {
  createBonjourBrowser,
  dialAddress,
  dialAddresses,
  createUsbWatcher,
  startUsbWatcher,
  listUsbWatcher,
  stopUsbWatcher,
} from './discovery';
import { until } from './testing/fake-link';
import { startFakeUsbmuxd, type FakeUsbmuxd } from './testing/fake-usbmuxd';
import { createUsbmuxClient } from './usbmux';

describe('dialAddresses', () => {
  const svc = (addresses: string[]) => ({ name: 'p', host: 'p.local', port: 1, addresses });
  it('prefers routable IPv4, then routable IPv6; drops link-local when a routable address exists', () => {
    expect(dialAddresses(svc(['fe80::1', '2001:db8::1', '169.254.3.4', '192.168.1.5']))).toEqual([
      '192.168.1.5',
      '2001:db8::1',
    ]);
  });
  it('real S08 record: Wi-Fi 172.x plus IPv6 link-local picks the Wi-Fi IPv4', () => {
    expect(dialAddresses(svc(['fe80::14b2:f782:764b:29a1', '192.0.2.10']))).toEqual(['192.0.2.10']);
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
    const w = createUsbWatcher(createUsbmuxClient({ socketPath: path }), () => changes++, 20);
    startUsbWatcher(w);
    mux.attach({ deviceId: 4, serialNumber: 'S' });
    await until(() => listUsbWatcher(w).length === 1);
    mux.attach({ deviceId: 5, serialNumber: 'T' });
    mux.detach(4);
    await until(
      () =>
        listUsbWatcher(w)
          .map((d) => d.deviceId)
          .join() === '5',
    );
    await mux.close(); // daemon restart: devices cleared
    await until(() => listUsbWatcher(w).length === 0);
    mux = await startFakeUsbmuxd(path);
    mux.attach({ deviceId: 6, serialNumber: 'U' });
    await until(
      () =>
        listUsbWatcher(w)
          .map((d) => d.deviceId)
          .join() === '6',
      2000,
      're-subscribe',
    );
    expect(changes).toBeGreaterThanOrEqual(5);
    stopUsbWatcher(w);
    await mux.close();
    mux = null;
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps retrying quietly when usbmuxd is missing', async () => {
    const w = createUsbWatcher(
      createUsbmuxClient({ socketPath: '/nonexistent/usbmuxd' }),
      () => {},
      10,
    );
    startUsbWatcher(w);
    await new Promise((r) => setTimeout(r, 50));
    expect(listUsbWatcher(w)).toEqual([]);
    stopUsbWatcher(w);
  });
});

describe('createBonjourBrowser', () => {
  function fakeFactory() {
    const instances: {
      mdns: EventEmitter;
      browser: EventEmitter & { services: unknown[]; stop(): void };
      destroyed: boolean;
      pendingDestroy: (() => void) | null;
    }[] = [];
    const create = () => {
      const mdns = new EventEmitter();
      const browser = Object.assign(new EventEmitter(), { services: [] as unknown[], stop() {} });
      const inst = { mdns, browser, destroyed: false, pendingDestroy: null as (() => void) | null };
      instances.push(inst);
      return {
        server: { mdns },
        find: () => browser,
        destroy: (cb?: () => void) => {
          inst.destroyed = true;
          inst.pendingDestroy = cb ?? null;
        },
      };
    };
    return { instances, create };
  }

  it('survives mDNS error events (EADDRINUSE) from the live and from an old socket', () => {
    const f = fakeFactory();
    const b = createBonjourBrowser('renderriff', { create: f.create as never, minRefreshMs: 0 });
    b.start(() => {});
    const err = Object.assign(new Error('in use'), { code: 'EADDRINUSE' });
    expect(() => f.instances[0]!.mdns.emit('error', err)).not.toThrow();
    expect(() => f.instances[0]!.mdns.emit('warning', err)).not.toThrow();
    b.refresh!();
    f.instances[0]!.pendingDestroy?.();
    // late error from the closed socket must not throw either
    expect(() => f.instances[0]!.mdns.emit('error', err)).not.toThrow();
    b.stop();
  });

  it('refresh closes the old instance first and rate-limits rebuilds', () => {
    const f = fakeFactory();
    let t = 1000;
    const b = createBonjourBrowser('renderriff', {
      create: f.create as never,
      minRefreshMs: 2000,
      now: () => t,
    });
    b.start(() => {});
    t += 100;
    b.refresh!(); // too soon: ignored
    expect(f.instances.length).toBe(1);
    expect(f.instances[0]!.destroyed).toBe(false);
    t += 5000;
    b.refresh!();
    expect(f.instances[0]!.destroyed).toBe(true);
    // the new socket is bound only after the old one finished closing
    expect(f.instances.length).toBe(1);
    f.instances[0]!.pendingDestroy!();
    expect(f.instances.length).toBe(2);
    b.stop();
    expect(f.instances[1]!.destroyed).toBe(true);
  });

  it('a stop() during a pending refresh does not start a new instance', () => {
    const f = fakeFactory();
    let t = 0;
    const b = createBonjourBrowser('renderriff', {
      create: f.create as never,
      minRefreshMs: 0,
      now: () => (t += 10_000),
    });
    b.start(() => {});
    b.refresh!();
    b.stop();
    f.instances[0]!.pendingDestroy?.();
    expect(f.instances.length).toBe(1);
  });
});
