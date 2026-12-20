// @vitest-environment jsdom
// K3: the kit ColorField is vernia-ui's ColorField; Escape or an invalid hex restores the committed
// colour, one commit = one onChange.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ColorField, parseHexColor } from './ColorField';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function mount(value = '#102030') {
  const log: string[] = [];
  act(() =>
    root.render(
      createElement(ColorField, {
        value,
        label: 'Tint',
        testId: 'tint',
        onChange: (h) => log.push(h),
      }),
    ),
  );
  const input = host.querySelector<HTMLInputElement>('[data-testid="tint"]')!;
  return { log, input };
}
const type = (input: HTMLInputElement, text: string) =>
  act(() => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    set.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
const key = (input: HTMLInputElement, k: string) =>
  act(() => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  });
const blur = (input: HTMLInputElement) =>
  act(() => {
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
  });

describe('parseHexColor', () => {
  it('expands 3 digits, lower-cases, rejects junk', () => {
    expect(parseHexColor('ABC')).toBe('#aabbcc');
    expect(parseHexColor(' #A0B1C2 ')).toBe('#a0b1c2');
    expect(parseHexColor('nope')).toBeNull();
  });
});

describe('ColorField (vernia-ui inside)', () => {
  it('shows the value, with the test ids on the input and the swatch', () => {
    const { input } = mount();
    expect(input.value).toBe('#102030');
    expect(host.querySelector('[data-testid="tint-swatch"]')).not.toBeNull();
  });
  it('Enter commits a valid hex once', () => {
    const { log, input } = mount();
    type(input, '#abcdef');
    key(input, 'Enter');
    expect(log).toEqual(['#abcdef']);
  });
  it('Escape restores the previous colour without a change', () => {
    const { log, input } = mount();
    type(input, '#abcdef');
    key(input, 'Escape');
    expect(input.value).toBe('#102030');
    expect(log).toEqual([]);
  });
  it('an invalid hex restores the previous colour on Enter without a change', () => {
    const { log, input } = mount();
    type(input, 'not a colour');
    key(input, 'Enter');
    expect(host.querySelector<HTMLInputElement>('[data-testid="tint"]')!.value).toBe('#102030');
    expect(log).toEqual([]);
  });
  it('an invalid hex restores the previous colour on blur without a change', () => {
    const { log, input } = mount();
    type(input, 'zzz');
    blur(input);
    expect(host.querySelector<HTMLInputElement>('[data-testid="tint"]')!.value).toBe('#102030');
    expect(log).toEqual([]);
  });
});
