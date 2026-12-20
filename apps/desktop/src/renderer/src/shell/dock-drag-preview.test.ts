// @vitest-environment jsdom
// UI07: the dock's tab / group drags get the kit drag chip (dockview's own ghost is replaced).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dockDragLabel, installDockDragPreview } from './dock-drag-preview';

const dock = () => {
  document.body.innerHTML = `<div class="dv-tabs-and-actions-container">
    <div class="dv-tab"><span>Console</span></div>
    <div class="dv-tab dv-active-tab"><span>Hierarchy</span></div>
    <div class="dv-void-container"></div></div><div id="elsewhere"></div>`;
  return document.body;
};
afterEach(() => {
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('dockDragLabel', () => {
  it('names a dragged tab, and a dragged group header by its active tab', () => {
    const b = dock();
    expect(dockDragLabel(b.querySelector('.dv-tab span'))).toBe('Console');
    expect(dockDragLabel(b.querySelector('.dv-void-container'))).toBe('Hierarchy');
  });
  it('is null for anything that is not a dock drag', () => {
    expect(dockDragLabel(dock().querySelector('#elsewhere'))).toBeNull();
    expect(dockDragLabel(null)).toBeNull();
  });
});

describe('installDockDragPreview', () => {
  it('sets the kit chip as the drag image after dockview (a listener on the document)', () => {
    vi.useFakeTimers();
    const b = dock();
    const off = installDockDragPreview(document);
    const order: string[] = [];
    // dockview's own listener on the tab runs first (target phase), then ours (document, bubble)
    const tab = b.querySelector('.dv-tab')!;
    tab.addEventListener('dragstart', () => order.push('dockview'));
    const image = vi.fn((el: Element) => order.push(`ours:${el.className}:${el.textContent}`));
    const ev = new Event('dragstart', { bubbles: true }) as DragEvent;
    Object.defineProperty(ev, 'dataTransfer', { value: { setDragImage: image } });
    tab.dispatchEvent(ev);
    expect(order).toEqual(['dockview', 'ours:rr-drag-preview:Console']);
    off();
    image.mockClear();
    tab.dispatchEvent(ev);
    expect(image).not.toHaveBeenCalled();
  });
});
