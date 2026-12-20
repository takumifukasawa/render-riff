// @vitest-environment jsdom
// UL1: the lab page renders without throwing (visual-only lab: no interaction tests). DG2: the next
// column draws its number and colour fields with vernia-ui.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { ComparePage } from './compare/ComparePage';
import { ACCENTS } from './look/accent';
import { DEFAULT_LOOK, LOOK_PRESETS, applyPreset, lookCssVars, lookToHash } from './look/look';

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

  it("the next column uses vernia-ui's NumberField where the target design does (UL1b, DG2)", () => {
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
      expect(next!.querySelectorAll('.vn-num [role="spinbutton"]').length).toBeGreaterThanOrEqual(
        min,
      );
      // the current column stays the real kit parts (a kit NumberField is vernia-ui inside since
      // K2 of DG6, so only the Slider still has none)
      if (title === 'Slider') expect(cur!.querySelector('.vn-num')).toBeNull();
    }
    // the vector rows join their fields in vernia-ui's vector box
    const inspector = cells('Inspector rows')[1]!;
    expect(inspector.querySelectorAll('.vn-num-vector')).toHaveLength(2);
    expect(inspector.querySelectorAll('.vn-num-vector [role="spinbutton"]')).toHaveLength(6);
  });

  it("the next column's ColorField is vernia-ui's: swatch and hex input (DG2)", () => {
    act(() => root.render(<ComparePage />));
    const [cur, next] = [...host.querySelectorAll('section[aria-label="ColorField"] .lab-panel')];
    const hex = next!.querySelector<HTMLInputElement>('.vn-color-row input[aria-label="Tint"]')!;
    expect(hex.value).toBe('#0090ff');
    expect(next!.querySelector('.vn-color-row .vn-color-swatch')).not.toBeNull();
    // K3: the kit's own ColorField (the current column) is vernia-ui's too
    expect(cur!.querySelector('.vn-color-row')).not.toBeNull();
  });

  it('the next column shows disabled and invalid NumberField / Slider / ColorField rows (UL2a5)', () => {
    act(() => root.render(<ComparePage />));
    for (const title of ['NumberField', 'Slider', 'ColorField']) {
      const next = host.querySelectorAll(`section[aria-label="${title}"] .lab-panel`)[1]!;
      expect(next.querySelector('[data-field-state="disabled"]')).not.toBeNull();
      expect(next.querySelector('[data-field-state="invalid"]')).not.toBeNull();
      expect(next.querySelector('.lfs-warn')).toBeNull();
    }
  });

  it('the app shell renders', () => {
    act(() => root.render(<App />));
    expect(host.textContent).toContain('UI lab');
    expect(host.querySelector('section#compare .lab-next')).not.toBeNull();
    // the look bar's theme reaches the next column: the vernia-ui fields sit under `.vn`
    expect(document.documentElement.classList.contains('vn')).toBe(true);
    expect(host.querySelector('section#compare .vn-num')?.closest('.vn')).not.toBeNull();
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
