import { describe, expect, it, vi } from 'vitest';
import { CHANNELS } from '../shared/channels';
import { roleFromSearch } from '../shared/app-windows';
import { createEnginePortApi } from './engine-port';

type Listener = (e: { ports: MessagePort[] }) => void;

function fakeIpc() {
  const listeners: Listener[] = [];
  return {
    ipc: {
      on: (ch: string, fn: Listener) => void (ch === CHANNELS.enginePort && listeners.push(fn)),
    },
    deliver: (p: MessagePort, frames?: MessagePort) =>
      listeners.forEach((fn) => fn({ ports: frames ? [p, frames] : [p] })),
  };
}
const port = (n: number) => ({ n, close: vi.fn() }) as unknown as MessagePort & { n: number };

describe('engine port preload (T411)', () => {
  it('holds the latest port until the page asks, closing an older held one', () => {
    const f = fakeIpc();
    const posted: MessagePort[][] = [];
    const api = createEnginePortApi(f.ipc as never, (p) => posted.push(p));
    const a = port(1);
    const b = port(2);
    f.deliver(a);
    f.deliver(b);
    expect(a.close).toHaveBeenCalled();
    expect(posted).toEqual([]);
    api.requestPort();
    expect(posted).toEqual([[b]]);
  });

  it('after the page asked, every new link is forwarded at once (reloads)', () => {
    const f = fakeIpc();
    const posted: MessagePort[][] = [];
    const api = createEnginePortApi(f.ipc as never, (p) => posted.push(p));
    api.requestPort();
    expect(posted).toEqual([]);
    const a = port(1);
    const b = port(2);
    f.deliver(a);
    f.deliver(b);
    expect(posted).toEqual([[a], [b]]);
  });

  it('SC08: the frame port travels with its link (held, replaced and closed together)', () => {
    const f = fakeIpc();
    const posted: MessagePort[][] = [];
    const api = createEnginePortApi(f.ipc as never, (p) => posted.push(p));
    const [a, fa, b, fb] = [port(1), port(2), port(3), port(4)];
    f.deliver(a, fa);
    f.deliver(b, fb);
    expect(a.close).toHaveBeenCalled();
    expect(fa.close).toHaveBeenCalled();
    api.requestPort();
    expect(posted).toEqual([[b, fb]]);
  });

  it('a link-down message drops a held port and tells the page', () => {
    const handlers = new Map<string, Listener>();
    const ipc = { on: (ch: string, fn: Listener) => void handlers.set(ch, fn) };
    const down = vi.fn();
    const posted: MessagePort[][] = [];
    const api = createEnginePortApi(ipc as never, (p) => posted.push(p), down);
    const a = port(1);
    handlers.get(CHANNELS.enginePort)!({ ports: [a] });
    handlers.get(CHANNELS.engineLinkDown)!({ ports: [] });
    expect(a.close).toHaveBeenCalled();
    expect(down).toHaveBeenCalledTimes(1);
    api.requestPort();
    expect(posted).toEqual([]); // the dead link's port is not handed over
  });

  it('role from the page query (default editor)', () => {
    expect(roleFromSearch('?role=output')).toBe('output');
    expect(roleFromSearch('?role=editor')).toBe('editor');
    expect(roleFromSearch('')).toBe('editor');
    expect(roleFromSearch('?role=x')).toBe('editor');
  });
});
