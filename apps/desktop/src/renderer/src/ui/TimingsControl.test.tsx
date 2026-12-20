// @vitest-environment jsdom
// P01: the 4 Hz hud tick changes every timing number; the pass rows must be updated in place, not
// re-created (a row keyed by its text was unmounted and mounted again on every tick: DOM churn).
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostTimings } from '../host/render-host';

let hud: { engine: { host: { timings: HostTimings } } } | null = null;
let notify: () => void = () => {};
vi.mock('../host/engine-client', async () => {
  const { useSyncExternalStore } = await import('react');
  return {
    useEngineEvent: () =>
      useSyncExternalStore(
        (cb) => ((notify = cb), () => {}),
        () => hud,
      ),
  };
});
const { TimingsControl } = await import('./TimingsControl');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tick = (a: number, b: number) => {
  hud = {
    engine: {
      host: {
        timings: {
          source: 'gpu',
          frameSpanMs: a + b,
          passes: [
            { name: 'game/a', gpuMs: a, cpuMs: 0.01 },
            { name: 'game/b', gpuMs: b, cpuMs: 0.02 },
          ],
        },
      },
    },
  };
  act(() => notify());
};

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  hud = null;
});

describe('TimingsControl (P01)', () => {
  it('keeps the same <li> per pass across hud ticks', () => {
    act(() => root.render(createElement(TimingsControl)));
    tick(1, 0.5);
    const before = [...host.querySelectorAll('li')];
    expect(before.map((li) => li.textContent)).toEqual([
      'game/a  gpu 1.00 ms  cpu 0.01 ms',
      'game/b  gpu 0.50 ms  cpu 0.02 ms',
    ]);
    tick(1.1, 0.6);
    const after = [...host.querySelectorAll('li')];
    expect(after[0]!.textContent).toBe('game/a  gpu 1.10 ms  cpu 0.01 ms');
    expect(after[0]).toBe(before[0]);
    expect(after[1]).toBe(before[1]);
  });
});
