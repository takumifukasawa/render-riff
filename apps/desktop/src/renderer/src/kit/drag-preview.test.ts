// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dragPreviewLabel, setDragPreview } from './drag-preview';

afterEach(() => {
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('dragPreviewLabel', () => {
  it('uses the last path segment', () => {
    expect(dragPreviewLabel('sdf/blob.glsl')).toBe('blob.glsl');
    expect(dragPreviewLabel('C:\\a\\b.glsl')).toBe('b.glsl');
  });
  it('is never empty and is bounded', () => {
    expect(dragPreviewLabel('')).toBe('item');
    expect(dragPreviewLabel('x'.repeat(100), 10)).toHaveLength(10);
  });
});

describe('setDragPreview', () => {
  it('hands a kit-styled element to setDragImage, then removes it', () => {
    vi.useFakeTimers();
    let seen: Element | null = null;
    setDragPreview(
      {
        dataTransfer: {
          setDragImage: (el: Element) => {
            seen = el;
            expect(document.body.contains(el)).toBe(true); // must be in the DOM when snapshotted
          },
        },
      },
      'sdf/blob.glsl',
    );
    expect((seen as unknown as HTMLElement).className).toBe('rr-drag-preview');
    expect((seen as unknown as HTMLElement).textContent).toBe('blob.glsl');
    vi.runAllTimers();
    expect(document.querySelector('.rr-drag-preview')).toBeNull();
  });
  it('does nothing without a data transfer', () => {
    setDragPreview({ dataTransfer: null }, 'a');
    expect(document.querySelector('.rr-drag-preview')).toBeNull();
  });
});
