// @vitest-environment jsdom
// UL1: the lab pages render without throwing (visual-only lab: no interaction tests).
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { ComparePage } from './compare/ComparePage';
import { NumberFieldPage } from './next/NumberFieldPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  // jsdom has no ResizeObserver (ChipRow / Tabs measure with it); a no-op one is enough to render
  vi.stubGlobal(
    'ResizeObserver',
    vi.fn(function () {
      return { observe() {}, unobserve() {}, disconnect() {} };
    }),
  );
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('ui-lab pages render', () => {
  it('the compare page shows each part in the current and the next look', () => {
    act(() => root.render(<ComparePage />));
    expect(host.querySelectorAll('.lab-next').length).toBeGreaterThan(10);
    expect(host.querySelector('.rr-btn')).not.toBeNull();
  });

  it('the NumberField prototype page renders its fields and the snap button', () => {
    act(() => root.render(<NumberFieldPage />));
    expect(host.querySelectorAll('[role="spinbutton"]').length).toBeGreaterThan(5);
    expect(host.querySelector('button[aria-pressed]')).not.toBeNull();
  });

  it('the app shell renders', () => {
    act(() => root.render(<App />));
    expect(host.textContent).toContain('UI lab');
  });
});
