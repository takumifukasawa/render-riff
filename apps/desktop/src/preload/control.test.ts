import { describe, expect, it, vi } from 'vitest';
import { CHANNELS } from '../shared/channels';
import { createControlApi } from './control';

function fakeIpc() {
  const listeners = new Map<string, (e: unknown, v: unknown) => void>();
  const send = vi.fn();
  return {
    ipc: {
      on: (ch: string, fn: (e: unknown, v: unknown) => void) => listeners.set(ch, fn),
      removeListener: (ch: string) => listeners.delete(ch),
      send,
    },
    listeners,
    send,
  };
}

describe('control preload (AI01)', () => {
  it('passes only well-formed calls to the page', () => {
    const f = fakeIpc();
    const api = createControlApi(f.ipc as never);
    const calls: unknown[] = [];
    const off = api.onCall((c) => calls.push(c));
    const fire = f.listeners.get(CHANNELS.apiCall)!;
    fire({}, { id: 1, method: 'rr.status.editor', params: null, extra: 'dropped' });
    fire({}, { id: 'x', method: 'm' });
    fire({}, null);
    expect(calls).toEqual([{ id: 1, method: 'rr.status.editor', params: null }]);
    off();
    expect(f.listeners.has(CHANNELS.apiCall)).toBe(false);
  });

  it('sends well-formed replies and ready', () => {
    const f = fakeIpc();
    const api = createControlApi(f.ipc as never);
    api.reply({ id: 2, ok: true, result: { a: 1 } });
    api.reply({ id: 3, ok: false, error: { code: 'busy', message: 'drag' } });
    api.reply({ id: 4 } as never);
    api.ready();
    expect(f.send.mock.calls).toEqual([
      [CHANNELS.apiReply, { id: 2, ok: true, result: { a: 1 } }],
      [CHANNELS.apiReply, { id: 3, ok: false, error: { code: 'busy', message: 'drag' } }],
      [CHANNELS.apiReady],
    ]);
  });
});
