// @vitest-environment jsdom
// F5-7: the Remote panel: fixed rows from remote.state, the problems list, and remote.watch.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RemoteStateEvent } from '../host/protocol';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let remote: Partial<RemoteStateEvent> | null = null;
let stage3Open = true;
const sent: unknown[] = [];
const requests: [string, unknown][] = [];
let reply: unknown = { ok: true, name: 'calm', written: ['fx.gain'], warnings: [] };
vi.mock('../host/engine-client', () => ({
  useEngineEvent: (t: string) =>
    t === 'remote.state' ? remote : t === 'stage3.open' ? { open: stage3Open } : null,
  subscribeLatest: () => () => {},
  latestEvent: () => null,
  getEngineClient: () => ({
    send: (m: unknown) => sent.push(m) > 0,
    request: (t: string, req: unknown) => {
      requests.push([t, req]);
      return Promise.resolve(reply);
    },
  }),
}));
vi.mock('../capture/source-store', () => ({
  useSource: () => ({
    status: { state: 'connected', link: 'usb', stats: { clockOffsetMs: 0 } },
    recordings: [],
    listError: null,
  }),
}));
let shown = false;
vi.mock('../shell/panel-presence', () => ({
  panelPresence: () => (shown ? 'shown' : 'hidden'),
  subscribePanelPresence: () => () => {},
}));

import { RemotePanel } from './RemotePanel';

const full = (p: Partial<RemoteStateEvent>): RemoteStateEvent => ({
  open: false,
  rev: 0,
  inputs: 0,
  dropped: 0,
  stale: 0,
  limited: 0,
  limitedOpen: 0,
  unsent: 0,
  problems: [],
  presets: [],
  lastInput: null,
  ...p,
});

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  sent.length = 0;
  requests.length = 0;
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const render = () => act(() => root.render(createElement(RemotePanel)));
const text = (id: string) => host.querySelector(`[data-testid="${id}"]`)?.textContent ?? null;

describe('RemotePanel', () => {
  it('before any state: closed, every row there, no problems', () => {
    remote = null;
    render();
    expect(text('remote-connection')).toBe('closed');
    for (const k of ['last-input', 'latency', 'inputs', 'dropped', 'stale', 'limited'])
      expect(text(`remote-${k}`), k).not.toBeNull();
    expect(text('remote-problems-none')).toBe('none');
  });

  it('closed without Stage 3: says to open it', () => {
    remote = full({});
    stage3Open = false;
    render();
    expect(text('remote-connection')).toBe('closed: open Stage 3');
    stage3Open = true;
  });

  it('open: rev, counters, latency and the layout problems', () => {
    remote = full({
      open: true,
      rev: 2,
      inputs: 9,
      limited: 1,
      problems: ['remote.json: page 1: unknown control'],
      lastInput: { at: 1_000, t: 980, what: 'fx.gain' },
    });
    render();
    expect(text('remote-connection')).toBe('open · rev 2');
    expect(text('remote-inputs')).toBe('9');
    expect(text('remote-limited')).toBe('1');
    expect(text('remote-latency')).toBe('20 ms');
    expect(text('remote-problems')).toContain('unknown control');
  });

  it('remote.watch follows the panel being shown; unmount unwatches', () => {
    shown = true;
    remote = full({});
    render();
    expect(sent).toEqual([{ type: 'remote.watch', on: true }]);
    act(() => root.unmount());
    expect(sent.at(-1)).toEqual({ type: 'remote.watch', on: false });
    root = createRoot(host);
    shown = false;
  });

  it('F5-R1: presets of remote.json recall from the Mac (closed too); the result is shown', async () => {
    remote = full({ presets: ['calm', 'loud'] });
    render();
    const btn = host.querySelector<HTMLButtonElement>('[data-testid="remote-preset-calm"]');
    expect(btn).not.toBeNull();
    expect(host.querySelector('[data-testid="remote-preset-loud"]')).not.toBeNull();
    await act(async () => {
      btn!.click();
      await Promise.resolve();
    });
    expect(requests).toEqual([['remote.preset', { name: 'calm' }]]);
    expect(text('remote-preset-result')).toBe('calm: 1 param');
    reply = { ok: false, message: 'no preset "calm" in remote.json (presets: none)' };
    await act(async () => {
      btn!.click();
      await Promise.resolve();
    });
    expect(text('remote-preset-result')).toBe('no preset "calm" in remote.json (presets: none)');
  });

  it('F5-R1: no presets: a muted "none" row', () => {
    remote = full({});
    render();
    expect(text('remote-presets-none')).toBe('none');
  });
});
