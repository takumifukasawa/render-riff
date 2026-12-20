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

  it('U08: nothing failing: the same one-line slot says a quiet OK (no red, no alert)', () => {
    render({ others: null });
    const line = q('error-line');
    expect(line).not.toBeNull();
    expect(line?.getAttribute('data-state')).toBe('ok');
    expect(q('error-line-ok')?.textContent).toBe('OK');
    // decision 0013: text >= 4.5:1 (the muted panel token, styles/contrast.test.ts), 12 px
    expect(q('error-line-ok')?.className).toContain('text-vj-panel-fg-muted');
    expect(line?.className).toContain('text-xs');
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(q('error-strip')).toBeNull();
  });

  it('U08: the line has one fixed height with and without an error, per layout', () => {
    const line = () => q('error-line')!.firstElementChild as HTMLElement;
    const heightClass = () => /\bh-\d+\b/.exec(line().className)?.[0] ?? 'none';
    for (const large of [false, true]) {
      render({ large });
      const ok = heightClass();
      expect(ok, `large=${large}`).toBe(large ? 'h-9' : 'h-8');
      expect(line().className).toContain('overflow-hidden');
      expect(line().className).toContain('whitespace-nowrap');
      render({
        large,
        diagnostics: [diag],
        conflict: true,
        notice: { kind: 'info', text: 'Saved' },
        others: {
          count: 2,
          firstId: 'b',
          firstLabel: 'lane 1',
          text: '2 other functions failing: lane 1, lane 2',
        },
        onShowFunction: () => {},
      });
      expect(q('error-line')?.getAttribute('data-state')).toBe('error');
      expect(heightClass(), `large=${large}, error`).toBe(ok);
      // everything is on that one line (no second row)
      expect(q('error-line')!.children.length).toBe(1);
    }
  });

  it('U08: the details open over the dock (absolute), closed by default', () => {
    render({ diagnostics: [diag] });
    expect(q('error-strip-details-panel')).toBeNull();
    act(() => (q('error-strip-details') as HTMLButtonElement).click());
    const panel = q('error-strip-details-panel');
    expect(panel?.className).toContain('absolute');
    expect(panel?.textContent).toContain('undefined variable nope');
  });

  it('U08: after the compiler gave up, Restart compiler is on the line itself', () => {
    const onRestartCompiler = vi.fn();
    const down: EditorDiagnostic = {
      ...diag,
      stage: 'Host',
      message: 'compiler unavailable: restart it',
    };
    render({ diagnostics: [down], onRestartCompiler });
    const b = host.querySelector<HTMLButtonElement>('[data-slot="restart-compiler"]');
    expect(b?.closest('[data-testid="error-strip"]')).not.toBeNull();
    act(() => b!.click());
    expect(onRestartCompiler).toHaveBeenCalled();
  });

  it('the conflict row buttons are kit buttons on the warn part (its border rule: kit.css .rr-errline-warn)', () => {
    render({ conflict: true });
    const conflict = host.querySelector('[data-slot="conflict"]')!;
    expect(conflict.className).toContain('rr-errline-warn');
    const buttons = [...conflict.querySelectorAll('button')];
    expect(buttons.map((b) => b.textContent)).toEqual(['Reload', 'Keep mine']);
    for (const b of buttons) expect(b.className).toContain('rr-btn');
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
    for (const b of buttons) expect(b.getAttribute('data-size'), b.textContent ?? '').toBe('lg');
  });
});
