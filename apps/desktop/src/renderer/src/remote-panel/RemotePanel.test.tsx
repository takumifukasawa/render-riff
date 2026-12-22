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
vi.mock('../host/engine-client', () => ({
  useEngineEvent: (t: string) =>
    t === 'remote.state' ? remote : t === 'stage3.open' ? { open: stage3Open } : null,
  subscribeLatest: () => () => {},
  getEngineClient: () => ({ send: (m: unknown) => sent.push(m) > 0 }),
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
  problems: [],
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
});
