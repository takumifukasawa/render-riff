// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EditorDiagnostic } from './diagnostics';
import { ErrorStrip, type ErrorStripProps } from './ErrorStrip';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const diag: EditorDiagnostic = {
  path: 'sketches/default/acceleration.glsl',
  stage: 'Validate',
  message: 'undefined variable nope',
  range: null,
};

const base: ErrorStripProps = {
  diagnostics: [],
  text: null,
  apiMissing: false,
  conflict: false,
  notice: null,
  onReload: () => {},
  onKeepMine: () => {},
};

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const render = (p: Partial<ErrorStripProps>) =>
  act(() => root.render(createElement(ErrorStrip, { ...base, ...p })));
const q = (testid: string) => host.querySelector(`[data-testid="${testid}"]`);

describe('ErrorStrip (V01)', () => {
  it('names the failing functions that are not shown, and Show selects the first one', () => {
    const onShowFunction = vi.fn();
    render({
      others: {
        count: 1,
        firstId: 'b',
        firstLabel: 'lane 1',
        text: '1 other function failing: lane 1',
      },
      onShowFunction,
    });
    expect(q('error-strip')).toBeNull(); // the shown function is fine
    const row = q('error-strip-others');
    expect(row?.textContent).toContain('1 other function failing: lane 1');
    expect(row?.textContent).toContain('last good still running');
    const show = row?.querySelector('button');
    expect(show?.textContent).toBe('Show lane 1');
    act(() => show?.click());
    expect(onShowFunction).toHaveBeenCalledWith('b');
  });

  it('the shown function error and the other functions together', () => {
    render({
      diagnostics: [diag],
      others: {
        count: 2,
        firstId: 'b',
        firstLabel: 'lane 1',
        text: '2 other functions failing: lane 1, lane 2',
      },
      onShowFunction: () => {},
    });
    expect(q('error-strip')).not.toBeNull();
    expect(q('error-strip-others')?.textContent).toContain('2 other functions failing');
  });

  it('nothing to say: no strip', () => {
    render({ others: null });
    expect(host.firstChild).toBeNull();
  });

  it('the conflict row buttons have a border that stands out on amber (3:1, not the grey token)', () => {
    render({ conflict: true });
    const buttons = [...host.querySelectorAll('[data-slot="conflict"] button')];
    expect(buttons.map((b) => b.textContent)).toEqual(['Reload', 'Keep mine']);
    for (const b of buttons) {
      expect(b.className).toContain('border-amber-300');
      expect(b.className).not.toContain('--vj-control-border');
    }
  });

  it('large (Show): every button is at least 32 px high', () => {
    render({
      diagnostics: [diag],
      conflict: true,
      others: {
        count: 1,
        firstId: 'b',
        firstLabel: 'lane 1',
        text: '1 other function failing: lane 1',
      },
      onShowFunction: () => {},
      large: true,
    });
    const buttons = [...host.querySelectorAll('button')];
    expect(buttons.length).toBeGreaterThanOrEqual(4);
    for (const b of buttons) expect(b.className, b.textContent ?? '').toMatch(/\bmin-h-8\b/);
  });
});
