// @vitest-environment jsdom
// F2 B2b (decision 0032 D12): KeyMarker state -> look (data-state), tip, aria, the action at
// pointerdown, and the same slot box in every state (0017 UI08).
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyMarker, keyMarkerAction, type KeyMarkerState } from './index';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = '';
  vi.useRealTimers();
});
const render = (n: ReactNode) => act(() => root.render(n));
const marker = () => document.querySelector<HTMLElement>('[data-slot="key-marker"]')!;
const down = (el: Element, init: PointerEventInit = {}) =>
  act(() => {
    el.dispatchEvent(
      new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, ...init }),
    );
  });
const click = (el: Element) =>
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
  });
/** A full press: pointerdown then click. */
const press = (el: Element, init: PointerEventInit = {}) => {
  down(el, init);
  click(el);
};

const STATES: KeyMarkerState[] = ['untracked', 'animated', 'partial', 'keyed'];

describe('KeyMarker', () => {
  it.each([
    ['untracked', 'false', 'add'],
    ['animated', 'false', 'add'],
    ['partial', 'mixed', 'add'],
    ['keyed', 'true', 'remove'],
  ] as const)('%s: aria-pressed %s, the click sends %s', (state, pressed, action) => {
    const onKey = vi.fn();
    render(<KeyMarker state={state} label="Position" tip="Key it" onKey={onKey} />);
    const el = marker();
    expect(el.dataset.state).toBe(state);
    expect(el.getAttribute('aria-pressed')).toBe(pressed);
    expect(el.getAttribute('aria-label')).toMatch(/^Key Position: /);
    expect(el.tabIndex).toBe(-1);
    expect(el.hasAttribute('aria-disabled')).toBe(false);
    expect(keyMarkerAction(state)).toBe(action);
    down(el);
    expect(onKey).not.toHaveBeenCalled(); // decided at pointerdown, sent on click
    click(el);
    expect(onKey).toHaveBeenCalledExactlyOnceWith(action);
  });

  it('a state change between pointerdown and click does not change the action (never a toggle)', () => {
    const onKey = vi.fn();
    render(<KeyMarker state="untracked" label="X" tip="t" onKey={onKey} />);
    down(marker());
    render(<KeyMarker state="keyed" label="X" tip="t" onKey={onKey} />);
    click(marker());
    expect(onKey).toHaveBeenCalledExactlyOnceWith('add');
  });

  it('a click without a pointerdown (keyboard, script) does nothing', () => {
    const onKey = vi.fn();
    render(<KeyMarker state="untracked" label="X" tip="t" onKey={onKey} />);
    click(marker());
    expect(onKey).not.toHaveBeenCalled();
  });

  it('pointerdown blurs a focused text field so its typed value commits before the click', () => {
    const order: string[] = [];
    const onKey = vi.fn(() => void order.push('key'));
    render(
      <>
        <input data-testid="f" onBlur={() => order.push('blur')} />
        <KeyMarker state="untracked" label="X" tip="t" onKey={onKey} />
      </>,
    );
    const input = document.querySelector<HTMLInputElement>('[data-testid="f"]')!;
    act(() => input.focus());
    press(marker());
    expect(order).toEqual(['blur', 'key']);
  });

  it('blocked: data-blocked and aria-disabled carry the reason, a press does nothing', () => {
    const onKey = vi.fn();
    render(
      <KeyMarker
        state="animated"
        label="Position"
        tip="Key it"
        blocked="Pause to key"
        onKey={onKey}
      />,
    );
    const el = marker();
    expect(el.dataset.blocked).toBe('Pause to key');
    expect(el.getAttribute('aria-disabled')).toBe('true');
    expect(el.dataset.state).toBe('animated'); // the shape of the state stays
    press(el);
    expect(onKey).not.toHaveBeenCalled();
  });

  it('only the primary button acts', () => {
    const onKey = vi.fn();
    render(<KeyMarker state="untracked" label="X" tip="t" onKey={onKey} />);
    press(marker(), { button: 2 });
    expect(onKey).not.toHaveBeenCalled();
  });

  it('the tip shows on hover; a blocked marker shows the reason instead', () => {
    render(<KeyMarker state="keyed" label="X" tip="Remove key at f12 in Main" />);
    act(() => {
      marker().dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      marker().dispatchEvent(new MouseEvent('mouseenter'));
      vi.advanceTimersByTime(2000);
    });
    expect(document.body.textContent).toContain('Remove key at f12 in Main');
    render(<KeyMarker state="keyed" label="X" tip="Remove key" blocked="No output link" />);
    act(() => {
      marker().dispatchEvent(new MouseEvent('mouseenter'));
      vi.advanceTimersByTime(2000);
    });
    expect(document.body.textContent).toContain('No output link');
    expect(document.body.textContent).not.toContain('Remove key');
  });

  it('renders one diamond element set per state; the half fill only on partial', () => {
    for (const s of STATES) {
      render(<KeyMarker state={s} label="X" tip="t" />);
      expect(marker().querySelectorAll('.rr-key-marker-shape')).toHaveLength(1);
      expect(marker().querySelectorAll('.rr-key-marker-fill')).toHaveLength(
        s === 'partial' ? 1 : 0,
      );
    }
  });

  it('the slot box does not depend on the state (one class, no per-state size in markup)', () => {
    const sig = (s: KeyMarkerState, blocked?: string) => {
      render(<KeyMarker state={s} label="X" tip="t" blocked={blocked} />);
      const el = marker();
      return `${el.className}|${el.style.cssText}|${el.querySelector('svg')!.getAttribute('viewBox')}`;
    };
    const base = sig('untracked');
    for (const s of STATES) {
      expect(sig(s)).toBe(base);
      expect(sig(s, 'blocked')).toBe(base);
    }
  });
});
