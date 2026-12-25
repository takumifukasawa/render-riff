import { describe, expect, it } from 'vitest';
import { CHANNELS } from '../shared/channels';
import { createCaptureApi } from './capture';

type Listener = (e: { ports: MessagePort[] }) => void;

function fakeIpc() {
  const listeners = new Map<string, Listener[]>();
  const sent: string[] = [];
  const invoked: { channel: string; args: unknown[] }[] = [];
  return {
    ipc: {
      on: (ch: string, fn: Listener) => void listeners.set(ch, [...(listeners.get(ch) ?? []), fn]),
      removeListener: () => {},
      send: (ch: string) => void sent.push(ch),
      invoke: (channel: string, ...args: unknown[]) => {
        invoked.push({ channel, args });
        return Promise.resolve(undefined);
      },
    },
    sent,
    invoked,
    deliverPort(p: MessagePort) {
      for (const fn of listeners.get(CHANNELS.capturePort) ?? []) fn({ ports: [p] });
    },
  };
}
const port = (n: number) => ({ n, close() {} }) as unknown as MessagePort;

describe('capture preload: frame port hand-over', () => {
  it('does not ask main for a port the first time (main sends one on page load)', () => {
    const f = fakeIpc();
    const posted: MessagePort[] = [];
    const api = createCaptureApi(f.ipc as never, (p) => posted.push(p));
    api.requestFramePort();
    expect(f.sent).toEqual([]);
    f.deliverPort(port(1));
    expect(posted.length).toBe(1);
  });

  it('a re-subscribe after the page released its port asks main for a new one and forwards it', () => {
    const f = fakeIpc();
    const posted: MessagePort[] = [];
    const api = createCaptureApi(f.ipc as never, (p) => posted.push(p));
    f.deliverPort(port(1)); // arrives before the page asked: held
    api.requestFramePort();
    expect(posted.length).toBe(1);
    expect(f.sent).toEqual([]);
    // the page's hub released the port; a later subscribe asks again
    api.requestFramePort();
    expect(f.sent).toEqual([CHANNELS.captureRequestPort]);
    f.deliverPort(port(2));
    expect(posted.length).toBe(2);
  });
});

describe('capture preload: configure / list', () => {
  it('configure invokes the configure channel with the settings', async () => {
    const f = fakeIpc();
    const api = createCaptureApi(f.ipc as never, () => {});
    const settings = { rgb: { width: 960, height: 720, quality: 0.7 }, fps: 30 };
    await api.configure(settings);
    expect(f.invoked).toEqual([{ channel: CHANNELS.captureConfigure, args: [settings] }]);
  });

  it('CF1: loopPlayback invokes the play-loop channel', async () => {
    const f = fakeIpc();
    await createCaptureApi(f.ipc as never, () => {}).loopPlayback(true);
    expect(f.invoked).toEqual([{ channel: CHANNELS.capturePlayLoop, args: [true] }]);
  });

  it('list passes includeWifi only when asked', async () => {
    const f = fakeIpc();
    const api = createCaptureApi(f.ipc as never, () => {});
    await api.list();
    await api.list({ includeWifi: true });
    expect(f.invoked.map((i) => i.args)).toEqual([
      [{ includeWifi: false }],
      [{ includeWifi: true }],
    ]);
  });
});
