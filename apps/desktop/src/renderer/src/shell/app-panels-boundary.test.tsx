// @vitest-environment jsdom
// G-R2 (review-G-spec #4, tech-debt "Dock panels have no error boundary"): a panel that throws
// while rendering shows its error inside that panel; the other panels stay drawn.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { guardedPanel } from './app-panels';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  // React reports the caught error on the console; keep the test output quiet
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

let broken = true;
function Thrower() {
  if (broken) throw new Error('doc has extra keys');
  return <p data-testid="healed">ok</p>;
}
function Fine() {
  return <p data-testid="fine">fine</p>;
}

describe('dock panel error boundary (G-R2)', () => {
  it('a throwing panel shows its error in place; the other panel stays drawn', () => {
    broken = true;
    const A = guardedPanel('VFX', Thrower);
    const B = guardedPanel('Inspector', Fine);
    act(() =>
      root.render(
        <>
          <A />
          <B />
        </>,
      ),
    );
    expect(host.querySelector('[data-testid="fine"]')).not.toBeNull();
    const err = host.querySelector<HTMLElement>('[data-slot="panel-error"]')!;
    expect(err).not.toBeNull();
    expect(err.getAttribute('role')).toBe('alert');
    expect(err.textContent).toContain('VFX');
    expect(err.textContent).toContain('doc has extra keys');
  });

  it('Retry draws the panel again', () => {
    broken = true;
    const A = guardedPanel('VFX', Thrower);
    act(() => root.render(<A />));
    broken = false;
    const retry = host.querySelector<HTMLButtonElement>('[data-testid="panel-error-retry"]')!;
    act(() => retry.click());
    expect(host.querySelector('[data-testid="healed"]')).not.toBeNull();
    expect(host.querySelector('[data-slot="panel-error"]')).toBeNull();
  });
});
