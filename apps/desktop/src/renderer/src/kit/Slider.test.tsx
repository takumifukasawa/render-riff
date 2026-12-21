// @vitest-environment jsdom
// Slider (vernia-ui 0.3.5 inside): `typed={false}` makes the bar a `slider` (click jumps, Home / End /
// Page keys), `valueText` reaches aria-valuetext, and the Slider keeps its decimals (1.00, not 1).
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Slider, type SliderProps } from './Slider';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  Element.prototype.setPointerCapture ??= () => {};
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const key = (k: string) =>
  new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true });

function mount(extra: Partial<SliderProps> = {}) {
  const changes: number[] = [];
  let value = extra.value ?? 0.5;
  const render = () =>
    root.render(
      createElement(Slider, {
        label: 'Gain',
        min: 0,
        max: 1,
        step: 0.05,
        testId: 's',
        onChange: (v: number) => {
          changes.push(v);
          value = v;
          render();
        },
        ...extra,
        value,
      }),
    );
  act(render);
  const el = () => host.querySelector<HTMLElement>('[data-testid="s-slider"]')!;
  const press = (k: string) => act(() => void el().dispatchEvent(key(k)));
  return { el, changes, press };
}

describe('Slider over vernia-ui 0.3.5', () => {
  it('typed: a spinbutton (default)', () => {
    expect(mount().el().getAttribute('role')).toBe('spinbutton');
  });

  it('typed={false}: role slider; Home / End / PageUp / PageDown / arrows work', () => {
    const { el, changes, press } = mount({ typed: false, value: 0.5 });
    expect(el().getAttribute('role')).toBe('slider');
    press('End');
    expect(changes.at(-1)).toBe(1);
    press('Home');
    expect(changes.at(-1)).toBe(0);
    press('PageUp');
    expect(changes.at(-1)).toBe(0.1); // 10 key steps (1 % of the range each)
    press('ArrowUp');
    expect(changes.at(-1)).toBe(0.15);
  });

  it('valueText reaches aria-valuetext (also after a value change)', () => {
    const { el, press } = mount({ valueText: (v) => `${Math.round(v * 100)} %`, value: 0.5 });
    expect(el().getAttribute('aria-valuetext')).toBe('50 %');
    press('ArrowUp');
    expect(el().getAttribute('aria-valuetext')).toBe('55 %');
  });

  it('keeps the step decimals: 1.00 is shown as 1.00', () => {
    const { el } = mount({ min: 0, max: 2, step: 0.01, value: 1 });
    expect(el().closest('.vn-num')?.textContent).toContain('1.00');
  });
});
