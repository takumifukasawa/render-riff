// @vitest-environment jsdom
// AT3: the TreePicker's roles, ARIA combobox state and keyboard in a DOM (the pure model has its
// own test; the real-browser run is e2e/design-ref.spec.ts and the timeline e2e of AT4).
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TreePicker, type TreeNode } from './index';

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
  document.body.innerHTML = '';
});
const render = (node: ReactNode) => act(() => root.render(node));
const key = (el: Element, k: string, init: KeyboardEventInit = {}) =>
  act(() => {
    el.dispatchEvent(
      new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }),
    );
  });
const type = (el: HTMLInputElement, text: string) =>
  act(() => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    set.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const input = () => q<HTMLInputElement>('[data-testid="tp-search"]');
const activeId = () => input().getAttribute('aria-activedescendant');
const activeText = () => document.getElementById(activeId()!)?.textContent;

const NODES: TreeNode[] = [
  {
    id: 'entities',
    label: 'Entities',
    children: [
      { id: 'e:cube', label: 'Cube' },
      { id: 'e:cam', label: 'Camera', disabled: true, reason: 'Already in the timeline' },
    ],
  },
  {
    id: 'params',
    label: 'Scene params',
    children: [
      {
        id: 'g:vfx',
        label: 'vfx',
        children: [
          {
            id: 'p:vfx.free.opacity',
            label: 'opacity',
            rawId: 'vfx.free.opacity',
          },
        ],
      },
    ],
  },
];

function open(over: Partial<React.ComponentProps<typeof TreePicker>> = {}) {
  const onPick = vi.fn();
  const onClose = vi.fn();
  render(
    <TreePicker
      nodes={NODES}
      anchor={{ left: 10, top: 10, width: 50, height: 20 }}
      aria-label="Add track"
      testId="tp"
      initial={{ expanded: ['entities'] }}
      onPick={onPick}
      onClose={onClose}
      {...over}
    />,
  );
  return { onPick, onClose };
}

describe('TreePicker', () => {
  it('is a combobox over a tree, the field has the focus and the first row is active', () => {
    open();
    expect(input().getAttribute('role')).toBe('combobox');
    expect(document.activeElement).toBe(input());
    expect(q('[role="tree"]').getAttribute('aria-label')).toBe('Add track');
    const items = [...document.querySelectorAll('[role="treeitem"]')];
    expect(items.map((i) => i.textContent)).toEqual(['Entities', 'Cube', 'Camera', 'Scene params']);
    expect(items[0]!.getAttribute('aria-expanded')).toBe('true');
    expect(items[3]!.getAttribute('aria-expanded')).toBe('false');
    expect(items[1]!.getAttribute('aria-level')).toBe('2');
    expect(activeText()).toBe('Entities');
    expect(input().getAttribute('aria-controls')).toBe(q('[role="tree"]').id);
  });

  it('starts on the preferred leaf and Enter takes it', () => {
    const { onPick } = open({ preferredId: 'e:cube' });
    expect(activeText()).toBe('Cube');
    key(input(), 'Enter');
    expect(onPick).toHaveBeenCalledWith('e:cube');
  });

  it('Up / Down move the active row, a disabled leaf with a reason is a stop that shows it', () => {
    const { onPick } = open({ preferredId: 'e:cube' });
    key(input(), 'ArrowDown');
    expect(activeText()).toBe('Camera');
    expect(q('[data-testid="tp-reason"]').textContent).toBe('Already in the timeline');
    key(input(), 'Enter');
    expect(onPick).not.toHaveBeenCalled();
    key(input(), 'ArrowDown');
    expect(activeText()).toBe('Scene params');
    expect(q('[data-testid="tp-reason"]').textContent).toBe('');
    expect(document.activeElement).toBe(input());
  });

  it('Left / Right / Enter expand and collapse groups while the query is empty', () => {
    open();
    key(input(), 'ArrowDown');
    key(input(), 'ArrowDown');
    key(input(), 'ArrowDown');
    expect(activeText()).toBe('Scene params');
    key(input(), 'ArrowRight');
    expect(document.querySelectorAll('[role="treeitem"]')).toHaveLength(5);
    key(input(), 'ArrowRight');
    expect(activeText()).toBe('vfx');
    key(input(), 'ArrowLeft');
    expect(activeText()).toBe('Scene params');
    key(input(), 'Enter');
    expect(document.querySelectorAll('[role="treeitem"]')).toHaveLength(4);
  });

  it('a query lists matching leaves flat with their path; Left / Right stay with the caret', () => {
    const { onPick } = open();
    type(input(), 'vfx.free');
    expect(q('[role="listbox"]')).toBeTruthy();
    const opts = [...document.querySelectorAll('[role="option"]')];
    expect(opts).toHaveLength(1);
    expect(opts[0]!.textContent).toContain('opacity');
    expect(opts[0]!.textContent).toContain('Scene params › vfx');
    expect(activeText()).toContain('opacity');
    const right = new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      input().dispatchEvent(right);
    });
    expect(right.defaultPrevented).toBe(false);
    key(input(), 'Enter');
    expect(onPick).toHaveBeenCalledWith('p:vfx.free.opacity');
  });

  it('marks the match and the active row follows the filter', () => {
    open();
    type(input(), 'cu');
    expect(q('mark.rr-tpick-hit').textContent).toBe('Cu');
    expect(activeText()).toContain('Cube');
    type(input(), 'zzz');
    expect(q('[data-testid="tp-empty"]').textContent).toBe('No match');
    expect(activeId()).toBeNull();
    key(input(), 'Enter'); // nothing active: nothing runs
  });

  it('Escape clears a query first, then closes with the focus returned', () => {
    const { onClose } = open();
    type(input(), 'cu');
    key(input(), 'Escape');
    expect(input().value).toBe('');
    expect(onClose).not.toHaveBeenCalled();
    expect(q('[role="tree"]')).toBeTruthy();
    key(input(), 'Escape');
    expect(onClose).toHaveBeenCalledWith(true);
  });

  it('ignores Enter and Escape while an IME composes', () => {
    const { onPick, onClose } = open({ preferredId: 'e:cube' });
    type(input(), 'cu');
    key(input(), 'Enter', { isComposing: true });
    key(input(), 'Escape', { isComposing: true });
    expect(onPick).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(input().value).toBe('cu');
  });

  it('a click runs an enabled leaf and toggles a group; a disabled leaf only shows its reason', () => {
    const { onPick } = open();
    act(() => q('[data-testid="tp-item-e:cam"]').click());
    expect(onPick).not.toHaveBeenCalled();
    expect(q('[data-testid="tp-reason"]').textContent).toBe('Already in the timeline');
    act(() => q('[data-testid="tp-item-params"]').click());
    expect(document.querySelectorAll('[role="treeitem"]')).toHaveLength(5);
    act(() => q('[data-testid="tp-item-e:cube"]').click());
    expect(onPick).toHaveBeenCalledWith('e:cube');
  });

  it('reports the query and open groups for the owner to keep', () => {
    const onStateChange = vi.fn();
    open({ onStateChange });
    type(input(), 'cu');
    expect(onStateChange).toHaveBeenLastCalledWith({ query: 'cu', expanded: ['entities'] });
  });

  it('renders a bounded window of a long list', () => {
    const many: TreeNode[] = Array.from({ length: 2000 }, (_, i) => ({
      id: `p${i}`,
      label: `param ${i}`,
    }));
    open({ nodes: many });
    const n = document.querySelectorAll('[role="treeitem"]').length;
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThan(80);
  });

  it('an outside press closes without a refocus', () => {
    const { onClose } = open();
    act(() => {
      document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledWith(false);
  });

  it('indent adds depth in the tree view only (AT4: entities in Hierarchy order)', () => {
    const nodes: TreeNode[] = [
      { id: 'g', label: 'Entities', children: [{ id: 'kid', label: 'Child', indent: 2 }] },
    ];
    open({ nodes, initial: { expanded: ['g'] } });
    const row = () => q('[data-testid="tp-item-kid"]');
    expect(row().style.getPropertyValue('--rr-depth')).toBe('3');
    type(input(), 'chi');
    expect(row().style.getPropertyValue('--rr-depth')).toBe('0');
  });
});
