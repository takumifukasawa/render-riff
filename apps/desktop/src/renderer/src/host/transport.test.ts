import { describe, expect, it, vi } from 'vitest';
import type { EngineCommand, EngineEvent } from './protocol';
import {
  createEngineClient,
  createEngineEndpoint,
  createInProcessPorts,
  createInProcessTransport,
  messagePortEndpoint,
  withTransfer,
} from './transport';
import type { GraphCapture } from '@render-riff/render-graph';

const quiet = { warn: () => {}, error: () => {} };
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('in-process transport', () => {
  it('delivers commands asynchronously and in order (MessagePort-like)', async () => {
    const { client, endpoint } = createInProcessTransport({ log: quiet });
    const seen: EngineCommand[] = [];
    endpoint.onCommand('param.set', (c) => seen.push(c));
    endpoint.onCommand('free.reanchor', (c) => seen.push(c));
    client.send({ type: 'param.set', id: 'vfx.pointcloud.throttle', value: 0.5 });
    client.send({ type: 'free.reanchor' });
    client.send({ type: 'param.set', id: 'field.enabled', value: true });
    expect(seen).toEqual([]); // not synchronous
    await tick();
    expect(seen.map((c) => c.type)).toEqual(['param.set', 'free.reanchor', 'param.set']);
    expect(seen[2]).toEqual({ type: 'param.set', id: 'field.enabled', value: true });
  });

  it('requests get their own reply; async handlers and errors', async () => {
    const { client, endpoint } = createInProcessTransport({ log: quiet });
    endpoint.handle('function.apply', async ({ id, text }) => {
      await tick();
      if (text === 'boom') throw new Error('compiler gone');
      return { id, revision: text.length, status: 'applied', diagnostics: [] };
    });
    const [a, b] = await Promise.all([
      client.request('function.apply', { id: 'x', text: 'abc' }),
      client.request('function.apply', { id: 'y', text: 'abcdef' }),
    ]);
    expect(a).toEqual({ id: 'x', revision: 3, status: 'applied', diagnostics: [] });
    expect(b.revision).toBe(6);
    await expect(client.request('function.apply', { id: 'x', text: 'boom' })).rejects.toThrow(
      'compiler gone',
    );
    await expect(client.request('compiler.restart', {})).rejects.toThrow(/no handler/);
  });

  it('events reach subscribers of their type only; unsubscribe works', async () => {
    const { client, endpoint } = createInProcessTransport({ log: quiet });
    const open = vi.fn();
    const diag = vi.fn();
    const off = client.on('stage3.open', open);
    client.on('function.diagnostics', diag);
    endpoint.emit({ type: 'stage3.open', open: true });
    endpoint.emit({ type: 'function.diagnostics', id: 'f', diagnostics: [] });
    await tick();
    expect(open).toHaveBeenCalledWith({ type: 'stage3.open', open: true });
    expect(diag).toHaveBeenCalledTimes(1);
    off();
    endpoint.emit({ type: 'stage3.open', open: false });
    await tick();
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('an event emitted before a reply arrives before it (one FIFO per direction)', async () => {
    const { client, endpoint } = createInProcessTransport({ log: quiet });
    const order: string[] = [];
    client.on('function.diagnostics', () => order.push('diagnostics'));
    endpoint.handle('function.apply', ({ id }) => {
      endpoint.emit({ type: 'function.diagnostics', id, diagnostics: [] });
      return { id, revision: 1, status: 'compile-failed', diagnostics: [] };
    });
    await client.request('function.apply', { id: 'f', text: '' }).then(() => order.push('reply'));
    expect(order).toEqual(['diagnostics', 'reply']);
  });

  it('clones payloads (no shared objects; non-cloneable data fails at once)', async () => {
    const [ui, engine] = createInProcessPorts();
    const got: EngineEvent[] = [];
    ui.onMessage((env) => env.kind === 'event' && got.push(env.msg));
    const diagnostics = [{ path: 'p', stage: 'Naga', message: 'm', range: null }];
    engine.post({
      kind: 'event',
      msg: { type: 'function.diagnostics', id: 'f', diagnostics } as never,
    });
    await tick();
    const e = got[0] as Extract<EngineEvent, { type: 'function.diagnostics' }>;
    expect(e.diagnostics).toEqual(diagnostics);
    expect(e.diagnostics).not.toBe(diagnostics);
    expect(() =>
      engine.post({ kind: 'event', msg: { type: 'stage3.open', open: () => true } as never }),
    ).toThrow();
  });

  it('unknown commands are reported once and do not throw; close rejects pending requests', async () => {
    const warn = vi.fn();
    const { client } = createInProcessTransport({ log: { warn, error: () => {} } });
    client.send({ type: 'free.reanchor' });
    client.send({ type: 'free.reanchor' });
    await tick();
    expect(warn).toHaveBeenCalledTimes(1);
    const { client: c2 } = createInProcessTransport({ log: quiet });
    const p = c2.request('compiler.restart', {});
    c2.close();
    await expect(p).rejects.toThrow(/closed/);
  });
});

describe('MessagePort transport (T411: editor <-> output window)', () => {
  it('a client queues messages until it has a port, then sends them in order', async () => {
    const endpoint = createEngineEndpoint(quiet);
    const client = createEngineClient();
    const seen: string[] = [];
    endpoint.onCommand('stage3.setOpen', (c) => seen.push(c.type));
    endpoint.onCommand('free.reanchor', (c) => seen.push(c.type));
    client.send({ type: 'stage3.setOpen', open: true });
    client.send({ type: 'free.reanchor' });
    expect(client.connected()).toBe(false);
    const [ui, engine] = createInProcessPorts();
    endpoint.connect(engine);
    client.setPort(ui);
    expect(client.connected()).toBe(true);
    await tick();
    expect(seen).toEqual(['stage3.setOpen', 'free.reanchor']);
  });

  it('a new port (editor reload / output reload) replaces the old one; pending requests reject', async () => {
    const endpoint = createEngineEndpoint(quiet);
    let release = () => {};
    endpoint.handle(
      'compiler.restart',
      () => new Promise((r) => (release = () => r({ ok: true }))),
    );
    const client = createEngineClient();
    const [ui1, en1] = createInProcessPorts();
    const detach1 = endpoint.connect(en1);
    client.setPort(ui1);
    const p = client.request('compiler.restart', {});
    await tick();
    const [ui2, en2] = createInProcessPorts();
    detach1();
    endpoint.connect(en2);
    client.setPort(ui2);
    await expect(p).rejects.toThrow(/reset/);
    release();
    // the new port works
    const opened = vi.fn();
    client.on('stage3.open', opened);
    endpoint.emit({ type: 'stage3.open', open: true });
    await tick();
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it('link down (output window closed / reloading): pending requests reject, commands and requests are refused, status event, a new port recovers', async () => {
    const endpoint = createEngineEndpoint(quiet);
    endpoint.handle('compiler.restart', () => new Promise(() => {}));
    const client = createEngineClient();
    const [ui1, en1] = createInProcessPorts();
    endpoint.connect(en1);
    client.setPort(ui1);
    const states: string[] = [];
    client.on('engine.status', (e) => states.push(e.status.state));
    const p = client.request('compiler.restart', {});
    await tick();
    client.setLinkDown('output window closed');
    await expect(p).rejects.toThrow(/output window closed/);
    expect(states).toEqual(['unlinked']);
    expect(client.connected()).toBe(false);
    // not queued, not silently dropped: send says so, request rejects
    expect(client.send({ type: 'free.reanchor' })).toBe(false);
    await expect(client.request('compiler.restart', {})).rejects.toThrow(/not connected/);
    // the output comes back: a new port works and nothing stale is replayed
    const seen = vi.fn();
    endpoint.onCommand('free.reanchor', seen);
    const [ui2, en2] = createInProcessPorts();
    endpoint.connect(en2);
    client.setPort(ui2);
    expect(client.send({ type: 'free.reanchor' })).toBe(true);
    await tick();
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('a request that gets no reply rejects after the timeout', async () => {
    vi.useFakeTimers();
    try {
      const endpoint = createEngineEndpoint(quiet);
      endpoint.handle('compiler.restart', () => new Promise(() => {}));
      const [ui, en] = createInProcessPorts();
      endpoint.connect(en);
      const client = createEngineClient(ui, { requestTimeoutMs: 1000 });
      const p = client.request('compiler.restart', {});
      const assertion = expect(p).rejects.toThrow(/timed out/);
      await vi.advanceTimersByTimeAsync(1001);
      await assertion;
      // a fast reply still resolves and leaves no timer behind
      endpoint.handle('compiler.restart', () => ({ ok: true }));
      const q = client.request('compiler.restart', {});
      await vi.advanceTimersByTimeAsync(10);
      await expect(q).resolves.toEqual({ ok: true });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('the endpoint serves several ports: events to all, a reply only to the asker', async () => {
    const endpoint = createEngineEndpoint(quiet);
    endpoint.handle('function.apply', ({ id }) => ({
      id,
      revision: 1,
      status: 'applied',
      diagnostics: [],
    }));
    const [uiA, enA] = createInProcessPorts();
    const [uiB, enB] = createInProcessPorts();
    endpoint.connect(enA);
    endpoint.connect(enB);
    const a = createEngineClient(uiA);
    const b = createEngineClient(uiB);
    const gotA = vi.fn();
    const gotB = vi.fn();
    a.on('stage3.open', gotA);
    b.on('stage3.open', gotB);
    const rawB: string[] = [];
    uiB.onMessage((env) => rawB.push(env.kind));
    endpoint.emit({ type: 'stage3.open', open: true });
    await a.request('function.apply', { id: 'f', text: '' });
    expect(gotA).toHaveBeenCalledTimes(1);
    expect(gotB).toHaveBeenCalledTimes(1);
    expect(rawB).toEqual(['event']); // no response leaked to B
  });

  it('onConnect runs for every new port (snapshot of the current state)', async () => {
    const endpoint = createEngineEndpoint(quiet);
    let n = 0;
    endpoint.onConnect(() => {
      n++;
      endpoint.emit({ type: 'stage3.open', open: n === 2 });
    });
    const [ui, en] = createInProcessPorts();
    const client = createEngineClient(ui);
    const got: boolean[] = [];
    client.on('stage3.open', (e) => got.push(e.open));
    endpoint.connect(en);
    await tick();
    const [ui2, en2] = createInProcessPorts();
    client.setPort(ui2);
    endpoint.connect(en2);
    await tick();
    expect(n).toBe(2);
    expect(got).toEqual([false, true]);
  });

  it('wraps a DOM MessagePort (structured clone across the channel)', async () => {
    const ch = new MessageChannel();
    const endpoint = createEngineEndpoint(quiet);
    endpoint.handle('function.apply', ({ id, text }) => ({
      id,
      revision: text.length,
      status: 'applied',
      diagnostics: [],
    }));
    endpoint.connect(messagePortEndpoint(ch.port2));
    const client = createEngineClient(messagePortEndpoint(ch.port1));
    const r = await client.request('function.apply', { id: 'f', text: 'abcd' });
    expect(r.revision).toBe(4);
    client.close();
    ch.port1.close();
  });

  it('D401: a reply registered with withTransfer moves its buffers (detached on the engine side)', async () => {
    const ch = new MessageChannel();
    const endpoint = createEngineEndpoint(quiet);
    let sent: ArrayBuffer | null = null;
    endpoint.handle('frameDebugger.capture', () => {
      const data = new Float32Array([4, 1, 0, 1]).buffer;
      sent = data;
      const res = { snapshots: [{ data }] } as unknown as GraphCapture;
      return withTransfer(res, [data]);
    });
    endpoint.connect(messagePortEndpoint(ch.port2));
    const client = createEngineClient(messagePortEndpoint(ch.port1));
    const r = await client.request('frameDebugger.capture', {});
    expect([...new Float32Array(r.snapshots[0]!.data)]).toEqual([4, 1, 0, 1]);
    expect(sent!.byteLength).toBe(0); // transferred, not copied
    client.close();
    ch.port1.close();
  });

  it('D401: the in-process transport transfers too', async () => {
    const { client, endpoint } = createInProcessTransport({ log: quiet });
    let sent: ArrayBuffer | null = null;
    endpoint.handle('frameDebugger.capture', () => {
      const data = new ArrayBuffer(16);
      sent = data;
      return withTransfer({ snapshots: [{ data }] } as unknown as GraphCapture, [data]);
    });
    const r = await client.request('frameDebugger.capture', {});
    expect(r.snapshots[0]!.data.byteLength).toBe(16);
    expect(sent!.byteLength).toBe(0);
  });
});
