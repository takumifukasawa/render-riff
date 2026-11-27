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
    deliver: (p: MessagePort) => listeners.forEach((fn) => fn({ ports: [p] })),
  };
}
const port = (n: number) => ({ n, close: vi.fn() }) as unknown as MessagePort & { n: number };

describe('engine port preload (T411)', () => {
  it('holds the latest port until the page asks, closing an older held one', () => {
    const f = fakeIpc();
    const posted: MessagePort[] = [];
    const api = createEnginePortApi(f.ipc as never, (p) => posted.push(p));
    const a = port(1);
    const b = port(2);
    f.deliver(a);
    f.deliver(b);
    expect(a.close).toHaveBeenCalled();
    expect(posted).toEqual([]);
    api.requestPort();
    expect(posted).toEqual([b]);
  });

  it('after the page asked, every new link is forwarded at once (reloads)', () => {
    const f = fakeIpc();
    const posted: MessagePort[] = [];
    const api = createEnginePortApi(f.ipc as never, (p) => posted.push(p));
    api.requestPort();
    expect(posted).toEqual([]);
    const a = port(1);
    const b = port(2);
    f.deliver(a);
    f.deliver(b);
    expect(posted).toEqual([a, b]);
  });

  it('role from the page query (default editor)', () => {
    expect(roleFromSearch('?role=output')).toBe('output');
    expect(roleFromSearch('?role=editor')).toBe('editor');
    expect(roleFromSearch('')).toBe('editor');
    expect(roleFromSearch('?role=x')).toBe('editor');
  });
});
