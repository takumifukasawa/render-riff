// @vitest-environment jsdom
// UL2e: the Knob kind renders its variants, rows and states (visual-only lab: a render smoke).
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { InputsLabPage } from './InputsLabPage';
import { KNOB_KIND } from './knob-kind';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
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

it('the Inputs lab shows the Knob variants A / B / C / D, the rows and the states (UL2e)', () => {
  act(() => root.render(<InputsLabPage kinds={[KNOB_KIND]} />));
  const kind = host.querySelector('section[data-kind="knob"]')!;
  const cards = [...kind.querySelectorAll('.lab-variant[data-variant]')];
  expect(cards.map((c) => c.getAttribute('data-variant'))).toEqual(['A', 'B', 'C', 'D']);
  for (const c of cards) {
    // a row-size knob and a big one, on the shared value
    const knobs = [...c.querySelectorAll('[role="slider"].lkn-knob')];
    expect(knobs).toHaveLength(2);
    expect(knobs.map((k) => k.getAttribute('aria-valuenow'))).toEqual(['0.42', '0.42']);
    expect(c.querySelector('.lkn[data-size="big"]')).not.toBeNull();
    // no words: only the number readout, and no fader until pressed
    expect(c.querySelector('.lkn-knob')!.textContent).toBe('');
    expect(c.querySelector('.lkn-readout')!.textContent).toBe('0.42');
    expect(c.querySelector('.lkn-fader')).toBeNull();
  }
  expect(kind.querySelectorAll('[data-testid="lab-rows-knob"] [role="slider"]')).toHaveLength(4);
  const trios = [...kind.querySelectorAll('[data-testid="lab-states-knob"] .lab-state-trio')];
  expect(trios).toHaveLength(4);
  for (const t of trios) {
    const [n, d, i] = [...t.querySelectorAll('.lab-state-cell')];
    expect(n!.querySelector('[data-field-state]')).toBeNull();
    const dk = d!.querySelector('.lkn-knob')!;
    expect(dk.getAttribute('data-field-state')).toBe('disabled');
    expect(dk.getAttribute('tabindex')).toBe('-1');
    expect(i!.querySelector('.lkn-knob[data-field-state="invalid"]')).not.toBeNull();
  }
});
