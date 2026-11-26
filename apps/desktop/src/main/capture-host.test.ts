import { describe, expect, it } from 'vitest';
import type { CaptureRequest, CaptureStatus, CaptureUtilityMessage } from '../shared/capture';
import { emptyCaptureStats } from '../shared/capture';
import { createCaptureHost, type CaptureUtilityHandle } from './capture-host';

class FakeChild implements CaptureUtilityHandle {
  posted: CaptureRequest[] = [];
  ports: string[] = [];
  killed = false;
  private msg: (m: CaptureUtilityMessage) => void = () => {};
  private exit: (c: number | null) => void = () => {};
  post(m: CaptureRequest): void {
    this.posted.push(m);
  }
  postPort(port: unknown): void {
    this.ports.push(port as string);
  }
  onMessage(cb: (m: CaptureUtilityMessage) => void): void {
    this.msg = cb;
  }
  onExit(cb: (c: number | null) => void): void {
    this.exit = cb;
  }
  kill(): void {
    this.killed = true;
  }
  emit(m: CaptureUtilityMessage): void {
    this.msg(m);
  }
  reply(i: number, value: unknown = null): void {
    this.emit({ type: 'reply', id: this.posted[i]!.id, ok: true, value });
  }
  crash(code: number | null = 1): void {
    this.exit(code);
  }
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
      const c = new FakeChild();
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

describe('capture host request timeouts', () => {
  function timed() {
    const children: FakeChild[] = [];
    const fired: { fn: () => void; ms: number; cleared: boolean }[] = [];
    const host = createCaptureHost(
      () => {
        const c = new FakeChild();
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
    t.children[0]!.reply(0, ['x']);
    await expect(p).resolves.toEqual(['x']);
    expect(t.fired[0]!.cleared).toBe(true);
    t.children[0]!.reply(0, ['late']); // no throw
  });

  it('does not time out record-stop (bounded by the quit finalizer instead)', async () => {
    const t = timed();
    const p = t.host.request({ type: 'record-stop' });
    expect(t.fired.length).toBe(0);
    t.children[0]!.reply(0, 'done');
    await expect(p).resolves.toBe('done');
  });
});

describe('capture host', () => {
  it('spawns the utility once and matches replies to requests by id', async () => {
    const s = setup();
    expect(s.children.length).toBe(1);
    const p1 = s.host.request({ type: 'list' });
    const p2 = s.host.request({ type: 'disconnect' });
    s.last().reply(1, 'second');
    s.last().reply(0, ['first']);
    await expect(p1).resolves.toEqual(['first']);
    await expect(p2).resolves.toBe('second');
    expect(s.children.length).toBe(1);
  });

  it('rejects a request with the utility error message', async () => {
    const s = setup();
    const p = s.host.request({ type: 'list' });
    s.last().emit({ type: 'reply', id: s.last().posted[0]!.id, ok: false, error: 'boom' });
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
    s.last().emit({ type: 'status', status: status('connected') });
    expect(s.statuses.map((x) => x.state)).toEqual(['connected']);
  });

  it('on a crash: fails pending requests, respawns with backoff, re-attaches the port and re-connects', async () => {
    const s = setup();
    s.host.attachRenderer();
    const c = s.host.request({ type: 'connect', target: { kind: 'tcp', host: 'h', port: 1 } });
    s.last().reply(0);
    await c;
    const pending = s.host.request({ type: 'list' });
    s.last().crash(9);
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
    s.last().reply(0);
    await c;
    const cfg = s.host.request({ type: 'configure', settings });
    s.last().reply(1);
    await cfg;
    s.last().crash();
    s.timers.fire();
    expect(s.last().posted[0]).toMatchObject({ type: 'connect' });
    s.last().reply(0);
    await new Promise((r) => setTimeout(r, 0));
    expect(s.last().posted[1]).toMatchObject({ type: 'configure', settings });
  });

  it('a new connect drops the previous connection settings (per connection)', async () => {
    const s = setup();
    const settings = { rgb: { width: 1280, height: 960, quality: 0.9 }, fps: 24 };
    const c = s.host.request({ type: 'connect', target: { kind: 'auto' } });
    s.last().reply(0);
    await c;
    const cfg = s.host.request({ type: 'configure', settings });
    s.last().reply(1);
    await cfg;
    const c2 = s.host.request({ type: 'connect', target: { kind: 'wifi' } });
    s.last().reply(2);
    await c2;
    s.last().crash();
    s.timers.fire();
    s.last().reply(0);
    await new Promise((r) => setTimeout(r, 0));
    expect(s.last().posted.map((m) => m.type)).toEqual(['connect']);
  });

  it('does not re-connect after an explicit disconnect', async () => {
    const s = setup();
    const c = s.host.request({ type: 'connect', target: { kind: 'auto' } });
    s.last().reply(0);
    await c;
    const d = s.host.request({ type: 'disconnect' });
    s.last().reply(1);
    await d;
    s.last().crash();
    s.timers.fire();
    expect(s.last().posted).toEqual([]);
  });

  it('gives up after the crash cap and reports unavailable until restart()', async () => {
    const s = setup({ crashCap: 2 });
    s.last().crash();
    expect(s.timers.q[0]?.ms).toBe(100);
    s.timers.fire();
    s.last().crash();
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
