import { describe, expect, it, vi } from 'vitest';
import type { EngineCommand, EngineEvent } from './protocol';
import { createInProcessPorts, createInProcessTransport } from './transport';

const quiet = { warn: () => {}, error: () => {} };
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('in-process transport', () => {
  it('delivers commands asynchronously and in order (MessagePort-like)', async () => {
    const { client, endpoint } = createInProcessTransport({ log: quiet });
    const seen: EngineCommand[] = [];
    endpoint.onCommand('param.set', (c) => seen.push(c));
    endpoint.onCommand('stage3.toggle', (c) => seen.push(c));
    client.send({ type: 'param.set', id: 'vfx.pointcloud.throttle', value: 0.5 });
    client.send({ type: 'stage3.toggle' });
    client.send({ type: 'param.set', id: 'field.enabled', value: true });
    expect(seen).toEqual([]); // not synchronous
    await tick();
    expect(seen.map((c) => c.type)).toEqual(['param.set', 'stage3.toggle', 'param.set']);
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
