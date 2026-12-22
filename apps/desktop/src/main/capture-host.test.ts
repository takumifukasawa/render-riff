import { describe, expect, it } from 'vitest';
import type { CaptureRequest, CaptureStatus, CaptureUtilityMessage } from '../shared/capture';
import { emptyCaptureStats } from '../shared/capture';
import { captureUtilityArgs, createCaptureHost, type CaptureUtilityHandle } from './capture-host';
type FakeChild = CaptureUtilityHandle & {
  posted: CaptureRequest[];
  ports: string[];
  killed: boolean;
  msg: (m: CaptureUtilityMessage) => void;
  exit: (c: number | null) => void;
  post(m: CaptureRequest): void;
  postPort(port: unknown): void;
  onMessage(cb: (m: CaptureUtilityMessage) => void): void;
  onExit(cb: (c: number | null) => void): void;
  kill(): void;
};

function createFakeChild(): FakeChild {
  const self: FakeChild = {
    posted: [],
    ports: [],
    killed: false,
    msg: () => {},
    exit: () => {},
    post: (m) => postFakeChild(self, m),
    postPort: (port) => postPortFakeChild(self, port),
    onMessage: (cb) => onMessageFakeChild(self, cb),
    onExit: (cb) => onExitFakeChild(self, cb),
    kill: () => killFakeChild(self),
  };
  return self;
}

function postFakeChild(self: FakeChild, m: CaptureRequest): void {
  self.posted.push(m);
}

function postPortFakeChild(self: FakeChild, port: unknown): void {
  self.ports.push(port as string);
}

function onMessageFakeChild(self: FakeChild, cb: (m: CaptureUtilityMessage) => void): void {
  self.msg = cb;
}

function onExitFakeChild(self: FakeChild, cb: (c: number | null) => void): void {
  self.exit = cb;
}

function killFakeChild(self: FakeChild): void {
  self.killed = true;
}

function emitFakeChild(self: FakeChild, m: CaptureUtilityMessage): void {
  self.msg(m);
}

function replyFakeChild(self: FakeChild, i: number, value: unknown = null): void {
  emitFakeChild(self, { type: 'reply', id: self.posted[i]!.id, ok: true, value });
}

function crashFakeChild(self: FakeChild, code: number | null = 1): void {
  self.exit(code);
}

function manualTimers() {
  const q: { fn: () => void; ms: number }[] = [];
  return {
    q,
    schedule: (fn: () => void, ms: number) => {
      const t = { fn, ms };
      q.push(t);
      return t;
    },
    cancel: (h: unknown) => {
      const i = q.indexOf(h as (typeof q)[number]);
      if (i >= 0) q.splice(i, 1);
    },
    fire: () => q.shift()?.fn(),
  };
}

function setup(opts: { crashCap?: number } = {}) {
  const children: FakeChild[] = [];
  const timers = manualTimers();
  const rendererPorts: string[] = [];
  const statuses: CaptureStatus[] = [];
  let pair = 0;
  let t = 0;
  const host = createCaptureHost(
    () => {
      const c = createFakeChild();
      children.push(c);
      return c;
    },
    {
      makePortPair: () => {
        pair++;
        return [`utility-${pair}`, `renderer-${pair}`];
      },
      sendRendererPort: (p) => rendererPorts.push(p as string),
      onStatus: (s) => statuses.push(s),
      schedule: timers.schedule,
      cancel: timers.cancel,
      now: () => t,
      crashCap: opts.crashCap ?? 3,
      baseDelayMs: 100,
    },
  );
  return {
    host,
    children,
    timers,
    rendererPorts,
    statuses,
    advance: (ms: number) => (t += ms),
    last: () => children.at(-1)!,
  };
}

const status = (state: CaptureStatus['state']): CaptureStatus => ({
  state,
  target: null,
  link: null,
  endpoint: null,
  lastError: null,
  device: null,
  stats: emptyCaptureStats(),
});

describe('capture utility args (F5-9a)', () => {
  const mux = { RENDER_RIFF_E2E_USBMUXD_SOCKET: '/tmp/x/usbmuxd' };
  it('passes the fake usbmuxd only to an unpackaged e2e build', () => {
    expect(captureUtilityArgs('/r', { ...mux, RENDER_RIFF_E2E: '1' }, false)).toEqual([
      '--recordings-dir=/r',
      '--usbmuxd-socket=/tmp/x/usbmuxd',
    ]);
  });
  it('never in a packaged app, nor without RENDER_RIFF_E2E', () => {
    expect(captureUtilityArgs('/r', { ...mux, RENDER_RIFF_E2E: '1' }, true)).toEqual([
      '--recordings-dir=/r',
    ]);
    expect(captureUtilityArgs('/r', mux, false)).toEqual(['--recordings-dir=/r']);
    expect(captureUtilityArgs('/r', { RENDER_RIFF_E2E: '1' }, false)).toEqual([
      '--recordings-dir=/r',
    ]);
  });
});

describe('capture host request timeouts', () => {
  function timed() {
    const children: FakeChild[] = [];
    const fired: { fn: () => void; ms: number; cleared: boolean }[] = [];
    const host = createCaptureHost(
      () => {
        const c = createFakeChild();
        children.push(c);
        return c;
      },
      {
        makePortPair: () => ['u', 'r'],
        sendRendererPort: () => {},
        onStatus: () => {},
        requestTimeoutMs: 1234,
        setRequestTimer: (fn, ms) => {
          const t = { fn, ms, cleared: false };
          fired.push(t);
          return t;
        },
        clearRequestTimer: (h) => ((h as { cleared: boolean }).cleared = true),
      },
    );
    return { host, children, fired };
  }

  it('rejects a request the utility never answers', async () => {
    const t = timed();
    const p = t.host.request({ type: 'play', file: 'a.rrclip', loop: false });
    expect(t.fired[0]!.ms).toBe(1234);
    t.fired[0]!.fn();
    await expect(p).rejects.toThrow(/timed out/);
  });

  it('clears the timer when the reply arrives, and a late reply is ignored', async () => {
    const t = timed();
    const p = t.host.request({ type: 'list' });
    replyFakeChild(t.children[0]!, 0, ['x']);
    await expect(p).resolves.toEqual(['x']);
    expect(t.fired[0]!.cleared).toBe(true);
    replyFakeChild(t.children[0]!, 0, ['late']); // no throw
  });

  it('does not time out record-stop (bounded by the quit finalizer instead)', async () => {
    const t = timed();
    const p = t.host.request({ type: 'record-stop' });
    expect(t.fired.length).toBe(0);
    replyFakeChild(t.children[0]!, 0, 'done');
    await expect(p).resolves.toBe('done');
  });
});

describe('capture host', () => {
  it('spawns the utility once and matches replies to requests by id', async () => {
    const s = setup();
    expect(s.children.length).toBe(1);
    const p1 = s.host.request({ type: 'list' });
    const p2 = s.host.request({ type: 'disconnect' });
    replyFakeChild(s.last(), 1, 'second');
    replyFakeChild(s.last(), 0, ['first']);
    await expect(p1).resolves.toEqual(['first']);
    await expect(p2).resolves.toBe('second');
    expect(s.children.length).toBe(1);
  });

  it('rejects a request with the utility error message', async () => {
    const s = setup();
    const p = s.host.request({ type: 'list' });
    emitFakeChild(s.last(), {
      type: 'reply',
      id: s.last().posted[0]!.id,
      ok: false,
      error: 'boom',
    });
    await expect(p).rejects.toThrow('boom');
  });

  it('gives the utility and the renderer the two ends of a fresh port per renderer load', () => {
    const s = setup();
    s.host.attachRenderer();
    s.host.attachRenderer(); // reload
    expect(s.last().ports).toEqual(['utility-1', 'utility-2']);
    expect(s.rendererPorts).toEqual(['renderer-1', 'renderer-2']);
  });

  it('forwards status messages', () => {
    const s = setup();
    emitFakeChild(s.last(), { type: 'status', status: status('connected') });
    expect(s.statuses.map((x) => x.state)).toEqual(['connected']);
  });

  it('on a crash: fails pending requests, respawns with backoff, re-attaches the port and re-connects', async () => {
    const s = setup();
    s.host.attachRenderer();
    const c = s.host.request({ type: 'connect', target: { kind: 'tcp', host: 'h', port: 1 } });
    replyFakeChild(s.last(), 0);
    await c;
    const pending = s.host.request({ type: 'list' });
    crashFakeChild(s.last(), 9);
    await expect(pending).rejects.toThrow(/exited/);
    expect(s.statuses.at(-1)?.lastError).toMatch(/capture process exited/);
    expect(s.timers.q[0]?.ms).toBe(100);
    s.timers.fire();
    expect(s.children.length).toBe(2);
    expect(s.last().ports).toEqual(['utility-2']);
    expect(s.rendererPorts).toEqual(['renderer-1', 'renderer-2']);
    expect(s.last().posted[0]).toMatchObject({
      type: 'connect',
      target: { kind: 'tcp', host: 'h', port: 1 },
    });
  });

  it('after a crash, re-connects and then re-applies the stream settings of that connection', async () => {
    const s = setup();
    const settings = { rgb: { width: 1280, height: 960, quality: 0.9 }, fps: 24 };
    const c = s.host.request({ type: 'connect', target: { kind: 'auto' } });
    replyFakeChild(s.last(), 0);
    await c;
    const cfg = s.host.request({ type: 'configure', settings });
    replyFakeChild(s.last(), 1);
    await cfg;
    crashFakeChild(s.last());
    s.timers.fire();
    expect(s.last().posted[0]).toMatchObject({ type: 'connect' });
    replyFakeChild(s.last(), 0);
    await new Promise((r) => setTimeout(r, 0));
    expect(s.last().posted[1]).toMatchObject({ type: 'configure', settings });
  });

  it('a new connect drops the previous connection settings (per connection)', async () => {
    const s = setup();
    const settings = { rgb: { width: 1280, height: 960, quality: 0.9 }, fps: 24 };
    const c = s.host.request({ type: 'connect', target: { kind: 'auto' } });
    replyFakeChild(s.last(), 0);
    await c;
    const cfg = s.host.request({ type: 'configure', settings });
    replyFakeChild(s.last(), 1);
    await cfg;
    const c2 = s.host.request({ type: 'connect', target: { kind: 'wifi' } });
    replyFakeChild(s.last(), 2);
    await c2;
    crashFakeChild(s.last());
    s.timers.fire();
    replyFakeChild(s.last(), 0);
    await new Promise((r) => setTimeout(r, 0));
    expect(s.last().posted.map((m) => m.type)).toEqual(['connect']);
  });

  it('F5-7: re-applies the remote plugin flag after a crash (the utility starts with it off)', () => {
    const s = setup();
    void s.host.request({ type: 'remote-enable', enabled: true }).catch(() => {});
    crashFakeChild(s.last());
    s.timers.fire();
    expect(s.last().posted[0]).toMatchObject({ type: 'remote-enable', enabled: true });
    void s.host.request({ type: 'remote-enable', enabled: false }).catch(() => {});
    crashFakeChild(s.last());
    s.timers.fire();
    expect(s.last().posted).toEqual([]);
  });

  it('does not re-connect after an explicit disconnect', async () => {
    const s = setup();
    const c = s.host.request({ type: 'connect', target: { kind: 'auto' } });
    replyFakeChild(s.last(), 0);
    await c;
    const d = s.host.request({ type: 'disconnect' });
    replyFakeChild(s.last(), 1);
    await d;
    crashFakeChild(s.last());
    s.timers.fire();
    expect(s.last().posted).toEqual([]);
  });

  it('gives up after the crash cap and reports unavailable until restart()', async () => {
    const s = setup({ crashCap: 2 });
    crashFakeChild(s.last());
    expect(s.timers.q[0]?.ms).toBe(100);
    s.timers.fire();
    crashFakeChild(s.last());
    expect(s.timers.q.length).toBe(0);
    await expect(s.host.request({ type: 'list' })).rejects.toThrow(/unavailable/);
    s.host.restart();
    expect(s.children.length).toBe(3);
  });

  it('dispose kills the child and rejects new requests', async () => {
    const s = setup();
    s.host.dispose();
    expect(s.children[0]!.killed).toBe(true);
    await expect(s.host.request({ type: 'list' })).rejects.toThrow(/disposed/);
  });
});
