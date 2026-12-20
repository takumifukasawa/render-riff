// @vitest-environment jsdom
// K3: the kit ColorField is vernia-ui's ColorField; Escape or an invalid hex restores the committed
// colour, one commit = one onChange.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ColorField, parseHexColor, type ColorFieldProps } from './ColorField';
import { escapeClaimed } from './escape-claims';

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

function mount(value = '#102030', extra: Partial<ColorFieldProps> = {}) {
  const log: string[] = [];
  act(() =>
    root.render(
      createElement(ColorField, {
        value,
        label: 'Tint',
        testId: 'tint',
        onChange: (h) => log.push(h),
        ...extra,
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

  it('opens the picker from the swatch and holds the Escape claim while it is open', () => {
    mount();
    expect(escapeClaimed()).toBe(false);
    const sw = host.querySelector<HTMLButtonElement>('[data-testid="tint-swatch"]')!;
    expect(sw.tagName).toBe('BUTTON');
    act(() => sw.click());
    expect(document.querySelector('.vn-color-popover')).not.toBeNull();
    expect(escapeClaimed()).toBe(true);
  });
  it('Escape in the picker restores the colour at open (one change) and closes it', () => {
    // controlled: the owner shows each change (vernia-ui does not re-send an unchanged value)
    const log: string[] = [];
    const render = (value: string) =>
      act(() =>
        root.render(
          createElement(ColorField, {
            value,
            label: 'Tint',
            testId: 'tint',
            onChange: (h) => {
              log.push(h);
              render(h);
            },
          }),
        ),
      );
    render('#102030');
    act(() => host.querySelector<HTMLButtonElement>('[data-testid="tint-swatch"]')!.click());
    const pop = document.querySelector<HTMLElement>('.vn-color-popover')!;
    // an arrow key on the plane is one step (one onChange)
    const plane = pop.querySelector<HTMLElement>('.vn-color-pick-strip')!;
    act(() => plane.focus());
    act(() => {
      plane.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'ArrowRight',
          code: 'ArrowRight',
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(log.length).toBe(1);
    act(() => {
      plane.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
    expect(log[log.length - 1]).toBe('#102030');
    expect(log.length).toBe(2);
    expect(document.querySelector('.vn-color-popover')).toBeNull();
    expect(escapeClaimed()).toBe(false);
  });
  it('a plane drag is one transaction: start, updates, end (no plain onChange)', () => {
    const calls: string[] = [];
    const { log } = mount('#102030', {
      onDragStart: () => calls.push('start'),
      onDrag: (h) => calls.push(`drag ${h}`),
      onDragEnd: () => calls.push('end'),
      onDragCancel: () => calls.push('cancel'),
    });
    act(() => host.querySelector<HTMLButtonElement>('[data-testid="tint-swatch"]')!.click());
    const plane = document.querySelector<HTMLElement>('.vn-color-plane')!;
    plane.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100 }) as DOMRect;
    plane.setPointerCapture = () => {};
    plane.releasePointerCapture = () => {};
    const ptr = (type: string, x: number, y: number) =>
      act(() => {
        const e = new MouseEvent(type, { clientX: x, clientY: y, bubbles: true, button: 0 });
        Object.defineProperty(e, 'pointerId', { value: 1 });
        plane.dispatchEvent(e);
      });
    ptr('pointerdown', 20, 20);
    ptr('pointermove', 60, 40);
    ptr('pointermove', 80, 50);
    ptr('pointerup', 80, 50);
    expect(calls[0]).toBe('start');
    expect(calls[calls.length - 1]).toBe('end');
    expect(calls.filter((c) => c === 'start').length).toBe(1);
    expect(calls.filter((c) => c.startsWith('drag')).length).toBeGreaterThan(0);
    expect(log).toEqual([]);
  });

  it('Escape while the swatch still has focus closes the picker and restores the colour', () => {
    const log: string[] = [];
    const render = (value: string) =>
      act(() =>
        root.render(
          createElement(ColorField, {
            value,
            label: 'Tint',
            testId: 'tint',
            onChange: (h) => {
              log.push(h);
              render(h);
            },
          }),
        ),
      );
    render('#102030');
    const sw = host.querySelector<HTMLButtonElement>('[data-testid="tint-swatch"]')!;
    act(() => sw.click());
    act(() => {
      document
        .querySelector('.vn-color-pick-strip')!
        .dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }),
        );
    });
    act(() => {
      sw.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
    expect(document.querySelector('.vn-color-popover')).toBeNull();
    expect(log[log.length - 1]).toBe('#102030');
  });

  function planeDrag(plane: HTMLElement, steps: Array<[string, number, number]>) {
    plane.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100 }) as DOMRect;
    plane.setPointerCapture = () => {};
    plane.releasePointerCapture = () => {};
    for (const [type, x, y] of steps)
      act(() => {
        const e = new MouseEvent(type, { clientX: x, clientY: y, bubbles: true, button: 0 });
        Object.defineProperty(e, 'pointerId', { value: 1 });
        plane.dispatchEvent(e);
      });
  }
  const esc = (el: Element) =>
    act(() => {
      el.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });

  it('Escape in another ColorField leaves this field popover and colour alone (C3)', () => {
    const logA: string[] = [];
    const logB: string[] = [];
    act(() =>
      root.render(
        createElement('div', null, [
          createElement(ColorField, {
            key: 'a',
            value: '#102030',
            label: 'A',
            testId: 'a',
            onChange: (h: string) => logA.push(h),
          }),
          createElement(ColorField, {
            key: 'b',
            value: '#405060',
            label: 'B',
            testId: 'b',
            onChange: (h: string) => logB.push(h),
          }),
        ]),
      ),
    );
    act(() => host.querySelector<HTMLButtonElement>('[data-testid="a-swatch"]')!.click());
    expect(document.querySelectorAll('.vn-color-popover').length).toBe(1);
    // keyboard focus is in B's text field
    const inputB = host.querySelector<HTMLInputElement>('[data-testid="b"]')!;
    act(() => inputB.focus());
    esc(inputB);
    expect(document.querySelectorAll('.vn-color-popover').length).toBe(1);
    expect(logA).toEqual([]);
    expect(logB).toEqual([]);
  });

  it('Escape during a picker drag ends it as a cancel and keeps the picker open; a second Escape closes it (C1, K9)', () => {
    const calls: string[] = [];
    const log: string[] = [];
    const render = (value: string) =>
      act(() =>
        root.render(
          createElement(ColorField, {
            value,
            label: 'Tint',
            testId: 'tint',
            onChange: (h) => {
              log.push(h);
              render(h);
            },
            onDragStart: () => calls.push('start'),
            onDrag: (h) => {
              calls.push('drag');
              render(h);
            },
            onDragEnd: () => calls.push('end'),
            onDragCancel: () => calls.push('cancel'),
            onDragLost: () => calls.push('lost'),
          }),
        ),
      );
    render('#102030');
    act(() => host.querySelector<HTMLButtonElement>('[data-testid="tint-swatch"]')!.click());
    const plane = document.querySelector<HTMLElement>('.vn-color-plane')!;
    planeDrag(plane, [
      ['pointerdown', 20, 20],
      ['pointermove', 60, 40],
    ]);
    esc(plane);
    expect(document.querySelector('.vn-color-popover')).not.toBeNull();
    expect(escapeClaimed()).toBe(true);
    expect(calls[0]).toBe('start');
    expect(calls[calls.length - 1]).toBe('cancel');
    expect(calls).not.toContain('end');
    expect(calls).not.toContain('lost');
    expect(log).toEqual([]);
    esc(plane);
    expect(document.querySelector('.vn-color-popover')).toBeNull();
    expect(escapeClaimed()).toBe(false);
  });

  it('partial hex text survives opening the picker and closing it without picking (K9)', () => {
    const { log, input } = mount();
    act(() => input.focus());
    type(input, '#12');
    const sw = host.querySelector<HTMLButtonElement>('[data-testid="tint-swatch"]')!;
    // focus moves to the swatch inside the row: the blur is not a commit / revert
    act(() => {
      input.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: sw }));
    });
    act(() => sw.click());
    expect(document.querySelector('.vn-color-popover')).not.toBeNull();
    expect(input.value).toBe('#12');
    esc(document.querySelector('.vn-color-pick-strip')!);
    expect(document.querySelector('.vn-color-popover')).toBeNull();
    expect(input.value).toBe('#12');
    expect(log).toEqual([]);
  });

  it('a lost pointer capture mid-picker-drag calls onDragLost (Record mode)', () => {
    const calls: string[] = [];
    mount('#102030', {
      onDragStart: () => calls.push('start'),
      onDrag: () => calls.push('drag'),
      onDragEnd: () => calls.push('end'),
      onDragLost: () => calls.push('lost'),
    });
    act(() => host.querySelector<HTMLButtonElement>('[data-testid="tint-swatch"]')!.click());
    const plane = document.querySelector<HTMLElement>('.vn-color-plane')!;
    planeDrag(plane, [
      ['pointerdown', 20, 20],
      ['pointermove', 60, 40],
      ['lostpointercapture', 60, 40],
    ]);
    expect(calls).toContain('start');
    expect(calls[calls.length - 1]).toBe('lost');
    expect(calls).not.toContain('end');
  });

  it('unmounting while the popover is open leaves no Escape claim and no popover', () => {
    mount();
    act(() => host.querySelector<HTMLButtonElement>('[data-testid="tint-swatch"]')!.click());
    expect(escapeClaimed()).toBe(true);
    act(() => root.render(createElement('div')));
    expect(document.querySelector('.vn-color-popover')).toBeNull();
    expect(escapeClaimed()).toBe(false);
  });

  it('typed hex text is not committed when the picker takes focus; the drag replaces it (C4, K9)', () => {
    const calls: string[] = [];
    const render = (value: string) =>
      act(() =>
        root.render(
          createElement(ColorField, {
            value,
            label: 'Tint',
            testId: 'tint',
            onChange: (h) => {
              calls.push(`change ${h}`);
              render(h);
            },
            onDragStart: () => calls.push('start'),
            onDrag: (h) => {
              calls.push('drag');
              render(h);
            },
            onDragEnd: () => calls.push('end'),
          }),
        ),
      );
    const drag = (x = 60) =>
      planeDrag(document.querySelector<HTMLElement>('.vn-color-plane')!, [
        ['pointerdown', 20, 20],
        ['pointermove', x, 40],
        ['pointerup', x, 40],
      ]);
    render('#102030');
    act(() => host.querySelector<HTMLButtonElement>('[data-testid="tint-swatch"]')!.click());
    const input = host.querySelector<HTMLInputElement>('[data-testid="tint"]')!;
    // vernia-ui 0.3.4: focus moving into the row's swatch / popover is no commit; the pick replaces the text
    act(() => input.focus());
    type(input, '#abcdef');
    drag();
    expect(calls.some((c) => c.startsWith('change'))).toBe(false);
    expect(calls[0]).toBe('start');
    expect(calls[calls.length - 1]).toBe('end');
    // text that is no colour yet cannot be committed: it reverts (blur revert), the drag continues
    calls.length = 0;
    act(() => input.focus());
    type(input, '#12');
    drag(90);
    expect(calls.some((c) => c.startsWith('change'))).toBe(false);
  });
});
