// @vitest-environment jsdom
// UL1: the lab pages render without throwing (visual-only lab: no interaction tests).
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { ComparePage } from './compare/ComparePage';
import { ACCENTS } from './look/accent';
import { DEFAULT_LOOK, LOOK_PRESETS, applyPreset, lookCssVars, lookToHash } from './look/look';
import { NumberFieldPage } from './next/NumberFieldPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  // jsdom has no ResizeObserver (ChipRow / Tabs measure with it); a no-op one is enough to render
  vi.stubGlobal(
    'ResizeObserver',
    vi.fn(function () {
      return { observe() {}, unobserve() {}, disconnect() {} };
    }),
  );
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('ui-lab pages render', () => {
  it('the compare page shows each part in the current and the next look', () => {
    act(() => root.render(<ComparePage />));
    expect(host.querySelectorAll('.lab-next').length).toBeGreaterThan(10);
    expect(host.querySelector('.rr-btn')).not.toBeNull();
  });

  it('the next column draws menus with a status column and a chevron trigger (UL1b)', () => {
    act(() => root.render(<ComparePage />));
    const menu = host.querySelector('section[aria-label="Menu"]')!;
    const [cur, next] = [...menu.querySelectorAll('.lab-panel')];
    expect(next!.querySelector('[aria-haspopup="menu"] .lab-chevron')).not.toBeNull();
    expect(next!.querySelectorAll('.rr-menu-item .lab-menu-icon').length).toBeGreaterThan(2);
    expect(next!.querySelector('.lab-dot[data-tone="error"]')).not.toBeNull();
    // the current column stays the kit's own markup
    expect(cur!.querySelector('.lab-menu-icon')).toBeNull();
  });

  it('the next column uses NumberFieldNext where the target design does (UL1b)', () => {
    act(() => root.render(<ComparePage />));
    const cells = (title: string) => [
      ...host.querySelectorAll(`section[aria-label="${title}"] .lab-panel`),
    ];
    for (const [title, min] of [
      ['NumberField', 3],
      ['Slider', 3],
      ['Inspector rows', 10],
    ] as const) {
      const [cur, next] = cells(title);
      expect(next!.querySelectorAll('.lnf-box[role="spinbutton"]').length).toBeGreaterThanOrEqual(
        min,
      );
      // the current column stays the real kit parts
      expect(cur!.querySelector('.lnf-box')).toBeNull();
    }
  });

  it('the NumberField prototype page renders its fields and the snap button', () => {
    act(() => root.render(<NumberFieldPage />));
    expect(host.querySelectorAll('[role="spinbutton"]').length).toBeGreaterThan(5);
    expect(host.querySelector('button[aria-pressed]')).not.toBeNull();
  });

  it('the app shell renders', () => {
    act(() => root.render(<App />));
    expect(host.textContent).toContain('UI lab');
  });

  it.each(LOOK_PRESETS.map((p) => [p.name, p] as const))(
    'the app renders with the %s look from the URL hash (UL1d; UL1g presets set greys and accent)',
    (name, preset) => {
      const look = applyPreset(DEFAULT_LOOK, preset);
      window.history.replaceState(null, '', lookToHash(look));
      act(() => root.render(<App />));
      const bar = host.querySelector('[role="toolbar"][aria-label="Look"]')!;
      expect(bar.querySelector('select')!.value).toBe(name);
      const html = document.documentElement.style;
      for (const [k, v] of Object.entries(lookCssVars(look)))
        expect(html.getPropertyValue(k)).toBe(v);
      expect(host.querySelectorAll('.lab-next').length).toBeGreaterThan(10);
      window.history.replaceState(null, '', '#');
    },
  );

  it.each(ACCENTS.map((a) => [a.label, a.id] as const))(
    'the app renders with the %s accent from the URL hash (UL1e)',
    (label, accent) => {
      const look = { ...DEFAULT_LOOK, accent, muted: accent === 'teal' };
      window.history.replaceState(null, '', lookToHash(look));
      act(() => root.render(<App />));
      const bar = host.querySelector('[role="toolbar"][aria-label="Look"]')!;
      const accentSelect = [...bar.querySelectorAll('select')].find((s) =>
        s.closest('label')?.textContent?.startsWith('Accent'),
      )!;
      expect(accentSelect.selectedOptions[0]!.textContent).toBe(label);
      const html = document.documentElement.style;
      for (const [k, v] of Object.entries(lookCssVars(look)))
        expect(html.getPropertyValue(k)).toBe(v);
      expect(host.querySelectorAll('.lab-next').length).toBeGreaterThan(10);
      window.history.replaceState(null, '', '#');
    },
  );
});
