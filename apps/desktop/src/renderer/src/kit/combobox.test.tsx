// @vitest-environment jsdom
// CA7: the editable Combobox (free text with suggestions): the pure model and the DOM behaviour.
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { comboboxKeyAction, comboboxMatches } from './combobox-model';
import { Combobox } from './index';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const opts = [
  { value: 'hit', detail: 'Spin' },
  { value: 'stop' },
  { value: 'rehit', detail: 'Flash' },
];

describe('combobox model', () => {
  it('shows everything for the committed or empty text, else prefix matches first', () => {
    expect(comboboxMatches(opts, 'hit', 'hit').map((o) => o.value)).toEqual([
      'hit',
      'stop',
      'rehit',
    ]);
    expect(comboboxMatches(opts, '', 'x')).toHaveLength(3);
    expect(comboboxMatches(opts, 'HI', 'x').map((o) => o.value)).toEqual(['hit', 'rehit']);
    expect(comboboxMatches(opts, 'zz', 'x')).toEqual([]);
  });

  it('keys: open / move (wrapping) / choose / commit / close / revert', () => {
    expect(comboboxKeyAction(false, 'ArrowDown', -1, 3)).toEqual({ type: 'open', index: 0 });
    expect(comboboxKeyAction(false, 'ArrowUp', -1, 3)).toEqual({ type: 'open', index: 2 });
    expect(comboboxKeyAction(false, 'ArrowDown', -1, 0)).toBeNull();
    expect(comboboxKeyAction(false, 'Enter', -1, 3)).toEqual({ type: 'commit' });
    expect(comboboxKeyAction(false, 'Escape', -1, 3)).toEqual({ type: 'revert' });
    expect(comboboxKeyAction(true, 'ArrowDown', 2, 3)).toEqual({ type: 'move', index: 0 });
    expect(comboboxKeyAction(true, 'ArrowUp', 0, 3)).toEqual({ type: 'move', index: 2 });
    expect(comboboxKeyAction(true, 'Enter', 1, 3)).toEqual({ type: 'choose' });
    expect(comboboxKeyAction(true, 'Enter', -1, 3)).toEqual({ type: 'commit' });
    expect(comboboxKeyAction(true, 'Escape', 1, 3)).toEqual({ type: 'close' });
    expect(comboboxKeyAction(true, 'a', 1, 3)).toBeNull();
  });
});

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
  document.body.innerHTML = '';
});

const key = (el: Element, k: string) =>
  act(() => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
  });
const type = (el: HTMLInputElement, text: string) =>
  act(() => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    set.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });

function Harness(p: { commits: string[] }) {
  const [v, setV] = useState('hit');
  return (
    <Combobox
      value={v}
      options={opts}
      aria-label="Event"
      testId="cb"
      tone={v === 'hit' ? undefined : 'warn'}
      onCommit={(x) => {
        p.commits.push(x);
        setV(x);
      }}
    />
  );
}

describe('Combobox', () => {
  it('is an ARIA combobox; Down opens the list, Enter chooses the active option', () => {
    const commits: string[] = [];
    act(() => root.render(<Harness commits={commits} />));
    const input = document.querySelector<HTMLInputElement>('[data-testid="cb"]')!;
    expect(input.getAttribute('role')).toBe('combobox');
    expect(input.getAttribute('aria-autocomplete')).toBe('list');
    key(input, 'ArrowDown');
    expect(input.getAttribute('aria-expanded')).toBe('true');
    const list = document.querySelector('[data-testid="cb-list"]')!;
    expect(input.getAttribute('aria-controls')).toBe(list.id);
    expect(list.querySelectorAll('[role="option"]')).toHaveLength(3);
    expect(list.textContent).toContain('Spin');
    key(input, 'ArrowDown');
    key(input, 'Enter');
    expect(commits).toEqual(['stop']);
    expect(input.value).toBe('stop');
    expect(input.getAttribute('aria-expanded')).toBe('false');
    expect(input.closest('.rr-combobox')!.getAttribute('data-tone')).toBe('warn');
  });

  it('typing filters; Enter commits free text; Escape closed reverts', () => {
    const commits: string[] = [];
    act(() => root.render(<Harness commits={commits} />));
    const input = document.querySelector<HTMLInputElement>('[data-testid="cb"]')!;
    type(input, 're');
    const options = document.querySelectorAll('[data-testid="cb-list"] [role="option"]');
    expect([...options].map((o) => o.getAttribute('data-testid'))).toEqual(['cb-option-rehit']);
    type(input, 'boom');
    key(input, 'Enter');
    expect(commits).toEqual(['boom']);
    type(input, 'zzz');
    key(input, 'Escape'); // closes nothing (no match shown): reverts
    expect(input.value).toBe('boom');
    expect(commits).toEqual(['boom']);
  });
});
