import { afterEach, describe, expect, it } from 'vitest';
import type { CaptureTarget } from '../../shared/capture';
import type { LinkSpec } from './link';
import {
  CaptureSession,
  backoffDelay,
  type ForwardedFrame,
  disposeCaptureSession,
  createCaptureSession,
  connectCaptureSession,
  statusCaptureSession,
  devicesChangedCaptureSession,
  disconnectCaptureSession,
  configureCaptureSession,
  setRemoteEnabledCaptureSession,
  sendRemoteCaptureSession,
} from './session';
import { MessageKind, type RemoteInputMessage } from '@render-riff/frame-format';
import {
  FakeEndpoint,
  until,
  sentKindsFakeLink,
  deliverFrameFakeLink,
  deliverControlFakeLink,
  remoteCloseFakeLink,
  deliverRawFakeLink,
  createFakeEndpoint,
  lastFakeEndpoint,
} from './testing/fake-link';

interface Rig {
  session: CaptureSession;
  frames: ForwardedFrame[];
  usb: FakeEndpoint[];
  wifi: FakeEndpoint[];
  manual: Map<string, FakeEndpoint>;
}

const sessions: CaptureSession[] = [];
afterEach(() => {
  for (const s of sessions.splice(0)) disposeCaptureSession(s);
});

function rig(opts: { usb?: number; wifi?: number; livenessTimeoutMs?: number } = {}): Rig {
  const usb = Array.from({ length: opts.usb ?? 0 }, (_, i) =>
    createFakeEndpoint('usb', `usb:${i}`),
  );
  const wifi = Array.from({ length: opts.wifi ?? 0 }, (_, i) =>
    createFakeEndpoint('wifi', `10.0.0.${i}:47800`),
  );
  const manual = new Map<string, FakeEndpoint>();
  const frames: ForwardedFrame[] = [];
  const resolve = (t: CaptureTarget): LinkSpec[] => {
    if (t.kind === 'auto') return usb; // decision 0006: auto = USB only
    if (t.kind === 'wifi') return wifi;
    if (t.kind === 'usb') return usb.filter((u) => u.endpoint === `usb:${t.deviceId}`);
    const key = `${t.host}:${t.port}`;
    if (!manual.has(key)) manual.set(key, createFakeEndpoint('wifi', key));
    return [manual.get(key)!];
  };
  const session = createCaptureSession({
    resolve,
    onFrame: (f) => frames.push(f),
    options: {
      baseDelayMs: 5,
      maxDelayMs: 40,
      pingIntervalMs: 20,
      livenessTimeoutMs: opts.livenessTimeoutMs ?? 10_000,
    },
  });
  sessions.push(session);
  return { session, frames, usb, wifi, manual };
}

const ids = (fs: ForwardedFrame[]) => fs.map((f) => f.frameId);

describe('backoffDelay', () => {
  it('doubles from the base and caps', () => {
    expect([0, 1, 2, 3, 10].map((n) => backoffDelay(n, 100, 1000))).toEqual([
      100, 200, 400, 800, 1000,
    ]);
  });
});

describe('CaptureSession', () => {
  it('connects to a manual tcp target, sends start and ping, forwards frames', async () => {
    const r = rig();
    connectCaptureSession(r.session, { kind: 'tcp', host: '127.0.0.1', port: 47800 });
    const ep = r.manual.get('127.0.0.1:47800')!;
    await until(() => statusCaptureSession(r.session).state === 'connected');
    const link = lastFakeEndpoint(ep);
    expect(sentKindsFakeLink(link).slice(0, 2)).toEqual(['start', 'ping']);
    deliverFrameFakeLink(link, 1);
    deliverFrameFakeLink(link, 2);
    expect(ids(r.frames)).toEqual([1, 2]);
    const st = statusCaptureSession(r.session);
    expect(st.link).toBe('wifi');
    expect(st.endpoint).toBe('127.0.0.1:47800');
    expect(st.stats.framesReceived).toBe(2);
    expect(st.stats.lastFrameId).toBe(2);
  });

  it('estimates the clock offset from pongs', async () => {
    const r = rig();
    connectCaptureSession(r.session, { kind: 'tcp', host: 'h', port: 1 });
    await until(() => statusCaptureSession(r.session).state === 'connected');
    const link = lastFakeEndpoint(r.manual.get('h:1')!);
    const ping = link.sent.find((m) => m.kind === 'ping');
    if (ping?.kind !== 'ping') throw new Error('no ping');
    const skew = 5_000;
    deliverControlFakeLink(link, {
      kind: 'pong',
      t0: ping.t0,
      t1: ping.t0 + skew,
      t2: ping.t0 + skew,
    });
    const st = statusCaptureSession(r.session);
    expect(st.stats.clockOffsetMs).not.toBeNull();
    expect(Math.abs(st.stats.clockOffsetMs! - skew)).toBeLessThan(50);
    expect(st.stats.rttMs).toBeGreaterThanOrEqual(0);
    // A frame stamped "now" on the device clock maps to a small latency on the Mac clock.
    deliverFrameFakeLink(link, 1, Date.now() + skew);
    expect(Math.abs(statusCaptureSession(r.session).stats.latencyMs!)).toBeLessThan(50);
    expect(r.frames[0]!.clockOffsetMs).toBeCloseTo(st.stats.clockOffsetMs!, 6);
  });

  it('drops the previous clock offset when a new link is adopted (stale offset, S08)', async () => {
    const r = rig();
    connectCaptureSession(r.session, { kind: 'tcp', host: 'h', port: 1 });
    const ep = r.manual.get('h:1')!;
    await until(() => statusCaptureSession(r.session).state === 'connected');
    const ping = lastFakeEndpoint(ep).sent.find((m) => m.kind === 'ping');
    if (ping?.kind !== 'ping') throw new Error('no ping');
    deliverControlFakeLink(lastFakeEndpoint(ep), {
      kind: 'pong',
      t0: ping.t0,
      t1: ping.t0 + 5_000,
      t2: ping.t0 + 5_000,
    });
    expect(statusCaptureSession(r.session).stats.clockOffsetMs).not.toBeNull();
    remoteCloseFakeLink(lastFakeEndpoint(ep), new Error('reset'));
    await until(
      () => ep.links.length === 2 && statusCaptureSession(r.session).state === 'connected',
    );
    // New connection, no pong yet: no offset (and so no latency) rather than the old one.
    expect(statusCaptureSession(r.session).stats.clockOffsetMs).toBeNull();
    expect(statusCaptureSession(r.session).stats.rttMs).toBeNull();
    deliverFrameFakeLink(lastFakeEndpoint(ep), 100);
    expect(r.frames.at(-1)!.clockOffsetMs).toBeNull();
    // The new pong re-establishes it from the new link only.
    const ping2 = lastFakeEndpoint(ep).sent.find((m) => m.kind === 'ping');
    if (ping2?.kind !== 'ping') throw new Error('no ping');
    deliverControlFakeLink(lastFakeEndpoint(ep), {
      kind: 'pong',
      t0: ping2.t0,
      t1: ping2.t0 - 7_000,
      t2: ping2.t0 - 7_000,
    });
    expect(Math.abs(statusCaptureSession(r.session).stats.clockOffsetMs! + 7_000)).toBeLessThan(50);
  });

  it('keeps sending pings periodically', async () => {
    const r = rig();
    connectCaptureSession(r.session, { kind: 'tcp', host: 'h', port: 1 });
    await until(() => statusCaptureSession(r.session).state === 'connected');
    const link = lastFakeEndpoint(r.manual.get('h:1')!);
    await until(
      () => sentKindsFakeLink(link).filter((k) => k === 'ping').length >= 3,
      1000,
      'pings',
    );
  });

  it('reconnects after the link drops and never forwards a duplicate id', async () => {
    const r = rig();
    connectCaptureSession(r.session, { kind: 'tcp', host: 'h', port: 1 });
    const ep = r.manual.get('h:1')!;
    await until(() => statusCaptureSession(r.session).state === 'connected');
    for (let i = 1; i <= 5; i++) deliverFrameFakeLink(lastFakeEndpoint(ep), i);
    remoteCloseFakeLink(lastFakeEndpoint(ep), new Error('reset'));
    expect(statusCaptureSession(r.session).state).toBe('reconnecting');
    await until(
      () => ep.links.length === 2 && statusCaptureSession(r.session).state === 'connected',
    );
    // The device resends its last frames on the new connection, then continues.
    for (let i = 3; i <= 8; i++) deliverFrameFakeLink(lastFakeEndpoint(ep), i);
    expect(ids(r.frames)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    const st = statusCaptureSession(r.session);
    expect(st.stats.reconnects).toBe(1);
    expect(st.stats.duplicatesDropped).toBe(3);
    expect(sentKindsFakeLink(lastFakeEndpoint(ep))[0]).toBe('start');
  });

  it('forgets duplicate-detection state when the target changes', async () => {
    const r = rig();
    connectCaptureSession(r.session, { kind: 'tcp', host: 'a', port: 1 });
    await until(() => statusCaptureSession(r.session).state === 'connected');
    for (let i = 1; i <= 5; i++) deliverFrameFakeLink(lastFakeEndpoint(r.manual.get('a:1')!), i);
    connectCaptureSession(r.session, { kind: 'tcp', host: 'b', port: 1 });
    await until(
      () =>
        r.manual.get('b:1')?.links.length === 1 &&
        statusCaptureSession(r.session).state === 'connected',
    );
    // A sender without sessionId whose ids restart low: not duplicates.
    for (let i = 2; i <= 4; i++) deliverFrameFakeLink(lastFakeEndpoint(r.manual.get('b:1')!), i);
    expect(ids(r.frames)).toEqual([1, 2, 3, 4, 5, 2, 3, 4]);
    expect(statusCaptureSession(r.session).stats.duplicatesDropped).toBe(0);
  });

  it('retries with backoff while nothing answers, then connects', async () => {
    const r = rig();
    let refuse = true;
    const ep = createFakeEndpoint('wifi', 'h:1');
    ep.fail = () => (refuse ? new Error('ECONNREFUSED') : null);
    r.manual.set('h:1', ep);
    connectCaptureSession(r.session, { kind: 'tcp', host: 'h', port: 1 });
    await until(() => ep.links.length >= 4, 2000, 'retries');
    expect(['connecting', 'reconnecting']).toContain(statusCaptureSession(r.session).state);
    expect(statusCaptureSession(r.session).lastError).toMatch(/ECONNREFUSED/);
    refuse = false;
    await until(() => statusCaptureSession(r.session).state === 'connected');
    expect(statusCaptureSession(r.session).lastError).toBeNull();
  });

  it('auto uses USB and never falls back to Wi-Fi when the USB port does not answer', async () => {
    const r = rig({ usb: 1, wifi: 1 });
    connectCaptureSession(r.session, { kind: 'auto' });
    await until(() => statusCaptureSession(r.session).state === 'connected');
    expect(statusCaptureSession(r.session).link).toBe('usb');
    expect(r.wifi[0]!.links.length).toBe(0);

    const r2 = rig({ usb: 1, wifi: 1 });
    r2.usb[0]!.fail = () => new Error('usbmux: Connect failed (Result 3)');
    connectCaptureSession(r2.session, { kind: 'auto' });
    await until(() => statusCaptureSession(r2.session).lastError !== null);
    await new Promise((res) => setTimeout(res, 80));
    expect(statusCaptureSession(r2.session).state).not.toBe('connected');
    expect(statusCaptureSession(r2.session).link).toBeNull();
    expect(r2.wifi[0]!.links.length).toBe(0);
  });

  it('auto with no USB device reports how to connect', async () => {
    const r = rig({ usb: 0, wifi: 1 });
    connectCaptureSession(r.session, { kind: 'auto' });
    await until(() => statusCaptureSession(r.session).lastError !== null);
    expect(statusCaptureSession(r.session).lastError).toMatch(
      /connect the iPhone by USB.*pick Wi-Fi/,
    );
    expect(statusCaptureSession(r.session).state).toBe('connecting');
    expect(r.wifi[0]!.links.length).toBe(0);
  });

  it('an explicit wifi target connects over Wi-Fi', async () => {
    const r = rig({ usb: 1, wifi: 1 });
    connectCaptureSession(r.session, { kind: 'wifi' });
    await until(() => statusCaptureSession(r.session).state === 'connected');
    expect(statusCaptureSession(r.session).link).toBe('wifi');
    expect(r.usb[0]!.links.length).toBe(0);
  });

  it('auto connects as soon as a USB device appears (devicesChanged)', async () => {
    const r = rig({ usb: 1 });
    let usbUp = false;
    r.usb[0]!.fail = () => (usbUp ? null : new Error('no device'));
    connectCaptureSession(r.session, { kind: 'auto' });
    await until(() => statusCaptureSession(r.session).lastError !== null);
    usbUp = true;
    devicesChangedCaptureSession(r.session);
    await until(() => statusCaptureSession(r.session).link === 'usb', 2000, 'usb up');
  });

  it('a stalled link (no bytes within the liveness timeout) is dropped and redialled', async () => {
    const r = rig({ livenessTimeoutMs: 60 });
    connectCaptureSession(r.session, { kind: 'tcp', host: 'h', port: 1 });
    const ep = r.manual.get('h:1')!;
    await until(() => statusCaptureSession(r.session).state === 'connected');
    await until(() => ep.links.length >= 2, 2000, 'redial');
    expect(ep.links[0]!.closeError?.message).toMatch(/timeout/);
  });

  it('accepts a far lower id as a restarted device session', async () => {
    const r = rig();
    connectCaptureSession(r.session, { kind: 'tcp', host: 'h', port: 1 });
    await until(() => statusCaptureSession(r.session).state === 'connected');
    const link = lastFakeEndpoint(r.manual.get('h:1')!);
    deliverFrameFakeLink(link, 500);
    deliverFrameFakeLink(link, 499); // duplicate-ish: dropped
    deliverFrameFakeLink(link, 1); // app restarted on the phone
    deliverFrameFakeLink(link, 2);
    expect(ids(r.frames)).toEqual([500, 1, 2]);
  });

  describe('sessionId', () => {
    async function connected() {
      const r = rig();
      connectCaptureSession(r.session, { kind: 'tcp', host: 'h', port: 1 });
      await until(() => statusCaptureSession(r.session).state === 'connected');
      return { r, link: lastFakeEndpoint(r.manual.get('h:1')!) };
    }

    it('a new sessionId resets the id sequence even for a small id drop', async () => {
      const { r, link } = await connected();
      deliverFrameFakeLink(link, 100, undefined, 'A');
      deliverFrameFakeLink(link, 101, undefined, 'A');
      deliverFrameFakeLink(link, 95, undefined, 'B'); // new session, drop of only 6 (heuristic would drop it)
      deliverFrameFakeLink(link, 96, undefined, 'B');
      expect(ids(r.frames)).toEqual([100, 101, 95, 96]);
      expect(statusCaptureSession(r.session).stats.duplicatesDropped).toBe(0);
    });

    it('the same sessionId never restarts, however far the id drops', async () => {
      const { r, link } = await connected();
      deliverFrameFakeLink(link, 500, undefined, 'A');
      deliverFrameFakeLink(link, 1, undefined, 'A'); // heuristic would accept; same session: duplicate
      deliverFrameFakeLink(link, 500, undefined, 'A');
      deliverFrameFakeLink(link, 501, undefined, 'A');
      expect(ids(r.frames)).toEqual([500, 501]);
      expect(statusCaptureSession(r.session).stats.duplicatesDropped).toBe(2);
    });

    it('frames without a sessionId keep the gap heuristic', async () => {
      const { r, link } = await connected();
      deliverFrameFakeLink(link, 500);
      deliverFrameFakeLink(link, 499);
      deliverFrameFakeLink(link, 1);
      expect(ids(r.frames)).toEqual([500, 1]);
    });

    it('a resend of the same session after reconnect is still deduplicated', async () => {
      const { r, link } = await connected();
      for (let i = 1; i <= 5; i++) deliverFrameFakeLink(link, i, undefined, 'A');
      for (let i = 3; i <= 7; i++) deliverFrameFakeLink(link, i, undefined, 'A');
      expect(ids(r.frames)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    });
  });

  it('disconnect sends stop, closes the link and stays idle', async () => {
    const r = rig();
    connectCaptureSession(r.session, { kind: 'tcp', host: 'h', port: 1 });
    const ep = r.manual.get('h:1')!;
    await until(() => statusCaptureSession(r.session).state === 'connected');
    disconnectCaptureSession(r.session);
    expect(sentKindsFakeLink(lastFakeEndpoint(ep))).toContain('stop');
    expect(lastFakeEndpoint(ep).closed).toBe(true);
    expect(lastFakeEndpoint(ep).flushedClose).toBe(true); // stop must be flushed, not destroyed away
    await new Promise((res) => setTimeout(res, 50));
    expect(ep.links.length).toBe(1);
    expect(statusCaptureSession(r.session).state).toBe('idle');
    expect(statusCaptureSession(r.session).target).toBeNull();
  });

  it('disconnect clears the last link error (decision 0042 §2: no header alert after it)', async () => {
    const r = rig();
    connectCaptureSession(r.session, { kind: 'tcp', host: 'h', port: 1 });
    await until(() => statusCaptureSession(r.session).state === 'connected');
    r.session.lastError = 'h:1: link closed';
    disconnectCaptureSession(r.session);
    expect(statusCaptureSession(r.session).lastError).toBeNull();
  });

  it('a new connect() replaces the previous target', async () => {
    const r = rig();
    connectCaptureSession(r.session, { kind: 'tcp', host: 'a', port: 1 });
    await until(() => statusCaptureSession(r.session).state === 'connected');
    connectCaptureSession(r.session, { kind: 'tcp', host: 'b', port: 2 });
    await until(() => statusCaptureSession(r.session).endpoint === 'b:2');
    expect(lastFakeEndpoint(r.manual.get('a:1')!).closed).toBe(true);
  });

  it('passes device status and error messages to the control callback and status', async () => {
    const controls: string[] = [];
    const r = rig();
    r.session.onControl = (m) => controls.push(m.kind);
    connectCaptureSession(r.session, { kind: 'tcp', host: 'h', port: 1 });
    await until(() => statusCaptureSession(r.session).state === 'connected');
    const link = lastFakeEndpoint(r.manual.get('h:1')!);
    deliverControlFakeLink(link, {
      kind: 'status',
      status: {
        state: 'streaming',
        fps: 30,
        framesSent: 9,
        framesDropped: 0,
        personMaskSupported: true,
      },
    });
    deliverControlFakeLink(link, { kind: 'error', code: 'thermal', message: 'too hot' });
    deliverRawFakeLink(link, { kind: 200, payload: new Uint8Array(3) }); // unknown kinds are skipped
    expect(controls).toEqual(['status', 'error']);
    const st = statusCaptureSession(r.session);
    expect(st.device).toEqual({ state: 'streaming', fps: 30, framesSent: 9, framesDropped: 0 });
    expect(st.lastError).toBe('device: thermal: too hot');
  });

  describe('configure (Mac -> phone config)', () => {
    const settings = { rgb: { width: 1280, height: 960, quality: 0.9 }, fps: 24 };
    const configs = (l: { sent: { kind: string }[] }) =>
      l.sent.filter((m) => m.kind === 'config') as unknown as {
        config: { rgb: unknown; fps: number; depthEncoding: string; personMask: boolean };
      }[];

    it('sends a config message on the current link', async () => {
      const r = rig();
      connectCaptureSession(r.session, { kind: 'tcp', host: 'h', port: 1 });
      await until(() => statusCaptureSession(r.session).state === 'connected');
      const link = lastFakeEndpoint(r.manual.get('h:1')!);
      configureCaptureSession(r.session, settings);
      expect(configs(link)).toEqual([
        {
          kind: 'config',
          config: { rgb: settings.rgb, fps: 24, depthEncoding: 'f32', personMask: true },
        },
      ]);
    });

    it('re-sends it right after start on an automatic reconnect, but not after a new connect()', async () => {
      const r = rig();
      connectCaptureSession(r.session, { kind: 'tcp', host: 'h', port: 1 });
      await until(() => statusCaptureSession(r.session).state === 'connected');
      const ep = r.manual.get('h:1')!;
      configureCaptureSession(r.session, settings);
      remoteCloseFakeLink(lastFakeEndpoint(ep), new Error('boom'));
      await until(
        () => ep.links.length === 2 && statusCaptureSession(r.session).state === 'connected',
      );
      const kinds = sentKindsFakeLink(lastFakeEndpoint(ep));
      expect(kinds.indexOf('config')).toBe(kinds.indexOf('start') + 1);
      expect(configs(lastFakeEndpoint(ep)).length).toBe(1);
      connectCaptureSession(r.session, { kind: 'tcp', host: 'h', port: 1 });
      await until(
        () => ep.links.length === 3 && statusCaptureSession(r.session).state === 'connected',
      );
      expect(configs(lastFakeEndpoint(ep)).length).toBe(0);
    });
  });

  it('truncates a long device error string in the status', async () => {
    const r = rig();
    connectCaptureSession(r.session, { kind: 'tcp', host: 'h', port: 1 });
    await until(() => statusCaptureSession(r.session).state === 'connected');
    deliverControlFakeLink(lastFakeEndpoint(r.manual.get('h:1')!), {
      kind: 'error',
      code: 'x',
      message: 'e'.repeat(50_000),
    });
    const st = statusCaptureSession(r.session);
    expect(st.lastError!.length).toBeLessThanOrEqual(310);
    expect(st.lastError!.startsWith('device: x: eee')).toBe(true);
  });

  it('a malformed frame closes the link (stream unusable) and redials', async () => {
    const r = rig();
    connectCaptureSession(r.session, { kind: 'tcp', host: 'h', port: 1 });
    const ep = r.manual.get('h:1')!;
    await until(() => statusCaptureSession(r.session).state === 'connected');
    deliverRawFakeLink(lastFakeEndpoint(ep), { kind: 1, payload: new Uint8Array(4) });
    expect(ep.links[0]!.closed).toBe(true);
    await until(
      () => ep.links.length === 2 && statusCaptureSession(r.session).state === 'connected',
    );
  });
});

describe('CaptureSession remote', () => {
  const input = (seq: number): RemoteInputMessage => ({
    kind: 'remoteInput',
    rev: 1,
    seq,
    t: 1,
    writes: [{ id: 'a', n: 0.5 }],
    press: [],
  });
  const values = { kind: 'remoteValues' as const, rev: 1, seq: 0, values: [] };

  async function connected(kind: 'usb' | 'wifi', enabled = true) {
    const r = rig({ usb: 1 });
    const got: unknown[] = [];
    r.session.onRemote = (m) => got.push(m);
    setRemoteEnabledCaptureSession(r.session, enabled);
    if (kind === 'usb') connectCaptureSession(r.session, { kind: 'auto' });
    else connectCaptureSession(r.session, { kind: 'tcp', host: 'h', port: 1 });
    await until(() => statusCaptureSession(r.session).state === 'connected');
    const link = lastFakeEndpoint(kind === 'usb' ? r.usb[0]! : r.manual.get('h:1')!);
    return { ...r, got, link };
  }

  it('USB + plugin on: forwards open and input, and sends remote-send to the link', async () => {
    const r = await connected('usb');
    deliverControlFakeLink(r.link, { kind: 'remoteOpen', open: true });
    deliverControlFakeLink(r.link, input(1));
    expect(r.got).toEqual([{ kind: 'remoteOpen', open: true }, input(1)]);
    expect(sendRemoteCaptureSession(r.session, values)).toBe(true);
    expect(r.link.sent.at(-1)).toEqual(values);
    deliverControlFakeLink(r.link, { kind: 'remoteOpen', open: false });
    expect(r.got.at(-1)).toEqual({ kind: 'remoteOpen', open: false });
    expect(sendRemoteCaptureSession(r.session, values)).toBe(false);
  });

  it('drops remote messages from a non-USB link and sends nothing to it', async () => {
    const r = await connected('wifi');
    deliverControlFakeLink(r.link, { kind: 'remoteOpen', open: true });
    deliverControlFakeLink(r.link, input(1));
    expect(r.got).toEqual([]);
    expect(r.session.remote.dropped).toBe(2);
    expect(sendRemoteCaptureSession(r.session, values)).toBe(false);
    expect(sentKindsFakeLink(r.link)).not.toContain('remoteValues');
  });

  it('plugin off: drops input, remembers the phone open state, and follows the flag', async () => {
    const r = await connected('usb', false);
    deliverControlFakeLink(r.link, { kind: 'remoteOpen', open: true });
    deliverControlFakeLink(r.link, input(1));
    expect(r.got).toEqual([]);
    expect(sendRemoteCaptureSession(r.session, values)).toBe(false);
    setRemoteEnabledCaptureSession(r.session, true);
    expect(r.got).toEqual([{ kind: 'remoteOpen', open: true }]);
    deliverControlFakeLink(r.link, input(2));
    setRemoteEnabledCaptureSession(r.session, false);
    deliverControlFakeLink(r.link, input(3));
    expect(r.got).toEqual([
      { kind: 'remoteOpen', open: true },
      input(2),
      { kind: 'remoteOpen', open: false },
    ]);
  });

  it('drops input before the phone said open', async () => {
    const r = await connected('usb');
    deliverControlFakeLink(r.link, input(1));
    expect(r.got).toEqual([]);
    expect(r.session.remote.dropped).toBe(1);
  });

  it('closes on link loss; the phone re-sends open after the reconnect', async () => {
    const r = await connected('usb');
    deliverControlFakeLink(r.link, { kind: 'remoteOpen', open: true });
    remoteCloseFakeLink(r.link, new Error('cable'));
    expect(r.got).toEqual([
      { kind: 'remoteOpen', open: true },
      { kind: 'remoteOpen', open: false },
    ]);
    await until(
      () => r.usb[0]!.links.length === 2 && statusCaptureSession(r.session).state === 'connected',
    );
    deliverControlFakeLink(r.usb[0]!.links[1]!, input(1));
    expect(r.got.length).toBe(2);
    deliverControlFakeLink(r.usb[0]!.links[1]!, { kind: 'remoteOpen', open: true });
    expect(r.got.at(-1)).toEqual({ kind: 'remoteOpen', open: true });
  });

  it('disconnect closes the remote', async () => {
    const r = await connected('usb');
    deliverControlFakeLink(r.link, { kind: 'remoteOpen', open: true });
    disconnectCaptureSession(r.session);
    expect(r.got.at(-1)).toEqual({ kind: 'remoteOpen', open: false });
  });

  it('a malformed remote payload drops only that message (the link stays)', async () => {
    const r = await connected('usb');
    deliverControlFakeLink(r.link, { kind: 'remoteOpen', open: true });
    deliverRawFakeLink(r.link, {
      kind: MessageKind.remoteInput,
      payload: new TextEncoder().encode('{"rev":"x"}'),
    });
    expect(r.link.closed).toBe(false);
    expect(r.session.remote.dropped).toBe(1);
    deliverControlFakeLink(r.link, input(2));
    expect(r.got.at(-1)).toEqual(input(2));
  });

  it('an over-cap remote message the reader skipped is dropped and counted (F5-R1, conc-8)', async () => {
    const r = await connected('usb');
    deliverControlFakeLink(r.link, { kind: 'remoteOpen', open: true });
    deliverRawFakeLink(r.link, {
      kind: MessageKind.remoteInput,
      payload: new Uint8Array(0),
      oversize: 70_000,
    });
    expect(r.link.closed).toBe(false);
    expect(r.session.remote.dropped).toBe(1);
    deliverControlFakeLink(r.link, input(3));
    expect(r.got.at(-1)).toEqual(input(3));
  });

  it('does not send a remote message over the control payload cap', async () => {
    const r = await connected('usb');
    deliverControlFakeLink(r.link, { kind: 'remoteOpen', open: true });
    const big = {
      ...values,
      values: Array.from({ length: 4000 }, (_, i) => ({
        id: `param-${i}-xxxx`,
        n: 0.5,
        held: false,
      })),
    };
    expect(sendRemoteCaptureSession(r.session, big)).toBe(false);
    expect(sentKindsFakeLink(r.link)).not.toContain('remoteValues');
    expect(r.session.remote.sendDropped).toBe(1);
  });
});
