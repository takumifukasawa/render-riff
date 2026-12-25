// @vitest-environment jsdom
// SH2: a key that belongs to an IME conversion does nothing in the kit's fields and dialogs, and
// does not reach the elements around a field (a rename in a tree, a popover that closes on Escape).
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ColorField, Combobox, Dialog, NumberField, TextField, VectorField } from './index';
import { isImeKey } from './ime-key';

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
  document.body.innerHTML = '';
});

const render = (node: ReactNode) => act(() => root.render(node));
const key = (el: Element, k: string, init: KeyboardEventInit = {}) =>
  act(() => {
    el.dispatchEvent(
      new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }),
    );
  });
const input = () => document.querySelector('input')!;
const type = (text: string) =>
  act(() => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    set.call(input(), text);
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });

/** The two ways a browser marks such a key. */
const IME: KeyboardEventInit[] = [{ isComposing: true }, { keyCode: 229 }];

describe('isImeKey', () => {
  it('reads a DOM event and a React one', () => {
    expect(isImeKey({ isComposing: true, keyCode: 13 })).toBe(true);
    expect(isImeKey({ isComposing: false, keyCode: 229 })).toBe(true);
    expect(isImeKey({ keyCode: 229, nativeEvent: { isComposing: true, keyCode: 13 } })).toBe(true);
    expect(isImeKey({ isComposing: false, keyCode: 13 })).toBe(false);
    expect(isImeKey({ keyCode: 13, nativeEvent: { isComposing: false, keyCode: 13 } })).toBe(false);
  });
});

describe('IME keys in the kit', () => {
  it('TextField: neither its own handler nor the element around it sees them', () => {
    const own = vi.fn();
    const around = vi.fn();
    render(
      <div onKeyDown={around}>
        <TextField aria-label="Name" onKeyDown={own} />
      </div>,
    );
    for (const init of IME) for (const k of ['Enter', 'Escape']) key(input(), k, init);
    expect(own).not.toHaveBeenCalled();
    expect(around).not.toHaveBeenCalled();
    key(input(), 'Enter');
    expect(own).toHaveBeenCalledTimes(1);
    expect(around).toHaveBeenCalledTimes(1);
  });

  it('Combobox: Enter and Escape keep the typed text and commit nothing', () => {
    const commit = vi.fn();
    render(<Combobox value="hit" options={[]} aria-label="Event" onCommit={commit} />);
    type('にほん');
    for (const init of IME) for (const k of ['Enter', 'Escape']) key(input(), k, init);
    expect(commit).not.toHaveBeenCalled();
    expect(input().value).toBe('にほん');
    key(input(), 'Enter');
    expect(commit).toHaveBeenCalledWith('にほん');
  });

  it('Dialog: Escape on a plain input inside does not close it', () => {
    const close = vi.fn();
    render(
      <Dialog title="T" onClose={close}>
        <input />
      </Dialog>,
    );
    for (const init of IME) key(input(), 'Escape', init);
    expect(close).not.toHaveBeenCalled();
    key(input(), 'Escape');
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('NumberField, VectorField, ColorField: Enter keeps the typing open', () => {
    const submit = vi.fn();
    const noop = () => {};
    const drag = { onDragStart: noop, onDrag: noop, onDragEnd: noop, onDragCancel: noop };
    const common = { label: 'N', step: 1, precision: 0, testId: 'n', onSubmit: submit, ...drag };
    const fields: [ReactNode, string][] = [
      [<NumberField key="n" {...common} value={1} />, '7'],
      [<VectorField key="v" {...common} value={[1, 2]} axes={['x', 'y']} />, '7'],
      [<ColorField key="c" label="C" value="#000000" onChange={submit} />, '#ff0000'],
    ];
    for (const [node, text] of fields) {
      submit.mockClear();
      render(node);
      if (!document.querySelector('input')) key(document.querySelector('[role]')!, 'Enter');
      const spin = document.querySelector('[role="spinbutton"], [role="slider"]');
      if (!document.querySelector('input') && spin) key(spin, 'Enter');
      type(text);
      submit.mockClear();
      for (const init of IME) key(input(), 'Enter', init);
      expect(submit).not.toHaveBeenCalled();
      expect(input().value).toBe(text);
      key(input(), 'Enter');
      expect(submit).toHaveBeenCalledTimes(1);
    }
  });
});
