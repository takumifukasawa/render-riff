import net from 'node:net';
import { describe, expect, it } from 'vitest';
import type { CaptureStatus } from '../../shared/capture';
import type { BonjourBrowserLike, UsbmuxLike } from './discovery';
import { createCaptureService } from './service';
import { encodeControlMessage, type ControlMessage } from '@render-riff/frame-format';
import type { FramePortLike } from './forwarder';

function stubs() {
  const calls = { bonjourStart: 0, listen: 0 };
  const bonjour: BonjourBrowserLike = {
    start: () => void calls.bonjourStart++,
    services: () => [{ name: 'phone', host: 'phone.local', port: 47800, addresses: ['10.0.0.2'] }],
    stop: () => {},
  };
  const usbmux: UsbmuxLike = {
    listen: (h) => {
      calls.listen++;
      h.onAttach({ deviceId: 7, serialNumber: '0123456789ABCDEF', connectionType: 'USB' });
      return Promise.resolve({ close: () => {} });
    },
    connect: () => Promise.reject(new Error('no port')),
  };
  return { calls, bonjour, usbmux };
}

describe('capture service', () => {
  it('plain list() and a tcp connect never start the Bonjour browser (no Local Network prompt in USB-only use)', async () => {
    const st: CaptureStatus[] = [];
    const s = stubs();
    const svc = createCaptureService({ ...s, emitStatus: (x) => st.push(x) });
    expect(s.calls).toEqual({ bonjourStart: 0, listen: 0 });
    await svc.handle({
      id: 1,
      type: 'connect',
      target: { kind: 'tcp', host: '127.0.0.1', port: 9 },
    });
    expect(s.calls).toEqual({ bonjourStart: 0, listen: 0 });
    const reply = await svc.handle({ id: 2, type: 'list' });
    expect(s.calls).toEqual({ bonjourStart: 0, listen: 1 });
    await svc.handle({ id: 3, type: 'list' });
    expect(s.calls).toEqual({ bonjourStart: 0, listen: 1 });
    expect((reply as { value: unknown }).value).toEqual([
      {
        id: 'usb:7',
        link: 'usb',
        label: 'USB device 7 (0123…CDEF)',
        target: { kind: 'usb', deviceId: 7 },
      },
    ]);
    expect(st[0]?.state).toBe('connecting');
    svc.dispose();
  });

  it('configure sends a config message on the current link and rejects out-of-range settings', async () => {
    const conns = new Set<net.Socket>();
    const got: Buffer[] = [];
    const server = net.createServer((c) => {
      conns.add(c);
      c.on('error', () => {});
      c.on('data', (d: Buffer) => got.push(d));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as net.AddressInfo).port;
    const s = stubs();
    const svc = createCaptureService({ ...s, emitStatus: () => {} });
    await svc.handle({ id: 1, type: 'connect', target: { kind: 'tcp', host: '127.0.0.1', port } });
    const deadline = Date.now() + 3000;
    while (svc.status().state !== 'connected' && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10));
    }
    const settings = { rgb: { width: 1280, height: 960, quality: 0.9 }, fps: 24 };
    expect(await svc.handle({ id: 2, type: 'configure', settings })).toMatchObject({ ok: true });
    const bad = await svc.handle({
      id: 3,
      type: 'configure',
      settings: { ...settings, fps: 500 },
    });
    expect(bad).toMatchObject({ ok: false, error: expect.stringContaining('fps') });
    await new Promise((r) => setTimeout(r, 50));
    const text = Buffer.concat(got).toString('latin1');
    expect(text).toContain('"width":1280');
    expect(text).not.toContain('"fps":500');
    svc.dispose();
    for (const c of conns) c.destroy();
    await new Promise((r) => server.close(r));
  });

  it('list with includeWifi starts Bonjour and adds the Wi-Fi candidates', async () => {
    const s = stubs();
    const svc = createCaptureService({ ...s, emitStatus: () => {} });
    const reply = await svc.handle({ id: 1, type: 'list', includeWifi: true });
    expect(s.calls).toEqual({ bonjourStart: 1, listen: 1 });
    expect((reply as { value: unknown[] }).value).toEqual([
      expect.objectContaining({ id: 'usb:7' }),
      {
        id: 'wifi:phone',
        link: 'wifi',
        label: 'phone (10.0.0.2:47800)',
        target: { kind: 'tcp', host: '10.0.0.2', port: 47800 },
      },
    ]);
    await svc.handle({ id: 2, type: 'list', includeWifi: true });
    expect(s.calls).toEqual({ bonjourStart: 1, listen: 1 });
    svc.dispose();
  });

  it('auto and usb connects start USB discovery only; a wifi connect starts Bonjour only', async () => {
    const s = stubs();
    const svc = createCaptureService({ ...s, emitStatus: () => {} });
    await svc.handle({ id: 1, type: 'connect', target: { kind: 'auto' } });
    expect(s.calls).toEqual({ bonjourStart: 0, listen: 1 });
    await svc.handle({ id: 2, type: 'connect', target: { kind: 'usb', deviceId: 7 } });
    expect(s.calls).toEqual({ bonjourStart: 0, listen: 1 });
    await svc.handle({ id: 3, type: 'connect', target: { kind: 'wifi' } });
    expect(s.calls).toEqual({ bonjourStart: 1, listen: 1 });
    svc.dispose();
  });

  it('wifi target dials the routable Bonjour address (not the cable link-local one) and never USB', async () => {
    const conns = new Set<net.Socket>();
    const server = net.createServer((c) => {
      conns.add(c);
      c.on('error', () => {});
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as net.AddressInfo).port;
    const s = stubs();
    let usbDialled = 0;
    s.usbmux.connect = () => {
      usbDialled++;
      return Promise.reject(new Error('should not dial usb'));
    };
    const bonjour: BonjourBrowserLike = {
      start: () => {},
      stop: () => {},
      services: () => [
        { name: 'phone', host: 'phone.local', port, addresses: ['169.254.9.9', '127.0.0.1'] },
      ],
    };
    const st: CaptureStatus[] = [];
    const svc = createCaptureService({ ...s, bonjour, emitStatus: (x) => st.push(x) });
    await svc.handle({ id: 1, type: 'connect', target: { kind: 'wifi' } });
    const deadline = Date.now() + 3000;
    while (svc.status().state !== 'connected' && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(svc.status()).toMatchObject({ state: 'connected', link: 'wifi' });
    expect(svc.status().endpoint).toBe(`127.0.0.1:${port}`);
    expect(usbDialled).toBe(0);
    svc.dispose();
    for (const c of conns) c.destroy();
    await new Promise((r) => server.close(r));
  });

  it('wifi target: re-queries Bonjour while nothing is found (missed announcement after relaunch, S08)', async () => {
    const conns = new Set<net.Socket>();
    const server = net.createServer((c) => {
      conns.add(c);
      c.on('error', () => {});
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as net.AddressInfo).port;
    let visible = false;
    let refreshes = 0;
    // The phone is advertised, but this browser instance never reports it (no onChange either)
    // until it is restarted.
    const bonjour: BonjourBrowserLike = {
      start: () => {},
      stop: () => {},
      refresh: () => {
        refreshes++;
        visible = true;
      },
      services: () =>
        visible ? [{ name: 'phone', host: 'phone.local', port, addresses: ['127.0.0.1'] }] : [],
    };
    const s = stubs();
    const svc = createCaptureService({
      ...s,
      bonjour,
      bonjourRefreshMs: 50,
      sessionOptions: { baseDelayMs: 20, maxDelayMs: 60 },
      emitStatus: () => {},
    });
    await svc.handle({ id: 1, type: 'connect', target: { kind: 'wifi' } });
    const deadline = Date.now() + 3000;
    while (svc.status().state !== 'connected' && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(svc.status()).toMatchObject({ state: 'connected', link: 'wifi' });
    expect(refreshes).toBeGreaterThanOrEqual(1);
    svc.dispose();
    for (const c of conns) c.destroy();
    await new Promise((r) => server.close(r));
  });

  it('remote over USB: gated by the plugin flag, forwarded to the port, remote-send goes to the phone', async () => {
    const conns: net.Socket[] = [];
    const got: Buffer[] = [];
    const server = net.createServer((c) => {
      conns.push(c);
      c.on('error', () => {});
      c.on('data', (d: Buffer) => got.push(d));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const tcpPort = (server.address() as net.AddressInfo).port;
    const s = stubs();
    s.usbmux.connect = () =>
      new Promise((res, rej) => {
        const sock = net.connect(tcpPort, '127.0.0.1', () => res(sock));
        sock.on('error', rej);
      });
    const svc = createCaptureService({ ...s, emitStatus: () => {} });
    const posted: unknown[] = [];
    let portCb: ((m: unknown) => void) | null = null;
    const port: FramePortLike = {
      postMessage: (m) => posted.push(m),
      onMessage: (cb) => (portCb = cb),
      close: () => {},
    };
    svc.attachPort(port);
    const wait = async (cond: () => boolean) => {
      const deadline = Date.now() + 3000;
      while (!cond() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
      expect(cond()).toBe(true);
    };
    const toPhone = (m: ControlMessage) => conns[0]!.write(encodeControlMessage(m));
    const remote = () => posted.filter((m) => (m as { type: string }).type === 'remote');
    const input: ControlMessage = {
      kind: 'remoteInput',
      rev: 1,
      seq: 1,
      t: 1,
      writes: [{ id: 'a', n: 0.5 }],
      press: [],
    };

    await svc.handle({ id: 1, type: 'connect', target: { kind: 'usb', deviceId: 7 } });
    await wait(() => svc.status().state === 'connected' && conns.length === 1);
    expect(svc.status().link).toBe('usb');

    // Plugin flag off (default): nothing but the attach-time closed state reaches the port (F5-R1).
    const closed = { type: 'remote', message: { kind: 'remoteOpen', open: false } };
    expect(remote()).toEqual([closed]);
    posted.splice(posted.indexOf(remote()[0]!), 1);
    toPhone({ kind: 'remoteOpen', open: true });
    toPhone(input);
    await new Promise((r) => setTimeout(r, 50));
    expect(remote()).toEqual([]);

    expect(await svc.handle({ id: 2, type: 'remote-enable', enabled: true })).toMatchObject({
      ok: true,
    });
    expect(remote()).toEqual([{ type: 'remote', message: { kind: 'remoteOpen', open: true } }]);
    toPhone(input);
    await wait(() => remote().length === 2);
    expect(remote()[1]).toEqual({ type: 'remote', message: input });

    portCb!({
      type: 'remote-send',
      message: { kind: 'remoteValues', rev: 1, seq: 77, values: [] },
    });
    await wait(() => Buffer.concat(got).toString('latin1').includes('"seq":77'));

    const bad = await svc.handle({ id: 3, type: 'remote-enable', enabled: 'yes' as never });
    expect(bad).toMatchObject({ ok: false });

    svc.dispose();
    for (const c of conns) c.destroy();
    await new Promise((r) => server.close(r));
  });
});
