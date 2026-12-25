// CF1: turning the iPhone module off and on, with the real `setupCapture` over a fake utility process.
import { beforeEach, expect, it, vi } from 'vitest';
import type { CaptureRequest, CaptureStatus, CaptureUtilityMessage } from '../shared/capture';
import { CHANNELS } from '../shared/channels';
import { registerSenderRole } from './ipc-guard';

type Child = {
  got: CaptureRequest[];
  say(m: CaptureUtilityMessage): void;
};
const children: Child[] = [];
const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/tmp' },
  ipcMain: {
    handle: (ch: string, fn: (e: unknown, ...a: unknown[]) => unknown) => handlers.set(ch, fn),
    on: () => {},
  },
  MessageChannelMain: class {
    port1 = { close: () => {} };
    port2 = { close: () => {} };
  },
  utilityProcess: {
    fork: () => {
      const cbs: ((m: CaptureUtilityMessage) => void)[] = [];
      const child: Child = { got: [], say: (m) => cbs.forEach((cb) => cb(m)) };
      children.push(child);
      return {
        postMessage: (m: CaptureRequest) => child.got.push(m),
        on: (ev: string, cb: (m: CaptureUtilityMessage) => void) => {
          if (ev === 'message') cbs.push(cb);
        },
        kill: () => {},
      };
    },
  },
}));

const connected = { state: 'connected', recording: { active: false } } as unknown as CaptureStatus;
const wc = {
  sent: [] as CaptureStatus[],
  send: (ch: string, s: CaptureStatus) => {
    if (ch === CHANNELS.captureStatus) wc.sent.push(s);
  },
};
const win = { isDestroyed: () => false, on: () => {}, webContents: wc };

beforeEach(() => {
  children.length = 0;
  handlers.clear();
  wc.sent.length = 0;
});

async function rig() {
  process.env['ELECTRON_RENDERER_URL'] = 'http://localhost:5173';
  const { setupCapture } = await import('./capture-ipc');
  const c = setupCapture({ on: () => {}, quit: () => {} });
  c.addStatusWindow(win as never);
  return c;
}

it('C1: a status of the utility that was turned off is dropped; the next one is heard', async () => {
  const c = await rig();
  c.setEnabled(true);
  children[0]!.say({ type: 'status', status: connected });
  expect(wc.sent.at(-1)!.state).toBe('connected');
  c.setEnabled(false);
  expect(children[0]!.got.at(-1)).toMatchObject({ type: 'record-stop' });
  children[0]!.say({ type: 'status', status: connected }); // the late answer
  expect(wc.sent.at(-1)!.state).toBe('idle');
  c.setEnabled(true);
  children[0]!.say({ type: 'status', status: connected });
  expect(wc.sent.at(-1)!.state).toBe('idle');
  children[1]!.say({ type: 'status', status: connected });
  expect(wc.sent.at(-1)!.state).toBe('connected');
});

it('C3: turning the module on tells the windows (no recording, no error: they list again)', async () => {
  const c = await rig();
  c.setEnabled(true);
  expect(wc.sent).toHaveLength(1);
  expect(wc.sent[0]).toMatchObject({ state: 'idle', lastError: null });
  expect(wc.sent[0]!.recording).toBeUndefined();
});

it('C4: play-loop goes to the utility', async () => {
  const c = await rig();
  c.setEnabled(true);
  const sender = {};
  registerSenderRole(sender as never, 'editor');
  const e = { sender, senderFrame: { url: 'http://localhost:5173/?role=editor' } };
  void handlers.get(CHANNELS.capturePlayLoop)!(e, true);
  expect(children[0]!.got.at(-1)).toMatchObject({ type: 'play-loop', loop: true });
});
