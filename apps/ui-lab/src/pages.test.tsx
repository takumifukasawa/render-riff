// @vitest-environment jsdom
// UL1: the lab pages render without throwing (visual-only lab: no interaction tests).
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { ComparePage } from './compare/ComparePage';
import { ACCENTS } from './look/accent';
import { HEADING_OPTIONS } from './guidelines/heading-options';
import { composeHash } from './guidelines/route';
import { DEFAULT_LOOK, LOOK_PRESETS, applyPreset, lookCssVars, lookToHash } from './look/look';
import { InputsLabPage } from './inputs/InputsLabPage';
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

  it('the next column shows disabled and invalid NumberField / Slider / ColorField rows (UL2a5)', () => {
    act(() => root.render(<ComparePage />));
    for (const title of ['NumberField', 'Slider', 'ColorField']) {
      const next = host.querySelectorAll(`section[aria-label="${title}"] .lab-panel`)[1]!;
      expect(next.querySelector('[data-field-state="disabled"]')).not.toBeNull();
      expect(next.querySelector('[data-field-state="invalid"]')).not.toBeNull();
      expect(next.querySelector('.lfs-warn')).toBeNull();
    }
  });

  it('the NumberField prototype page renders its fields and the snap button', () => {
    act(() => root.render(<NumberFieldPage />));
    expect(host.querySelectorAll('[role="spinbutton"]').length).toBeGreaterThan(5);
    expect(host.querySelector('button[aria-pressed]')).not.toBeNull();
  });

  it('the Inputs lab shows six working colour variants and their Inspector rows (UL2a)', () => {
    act(() => root.render(<InputsLabPage />));
    const kind = host.querySelector('section[data-kind="color"]')!;
    const cards = [...kind.querySelectorAll('.lab-variant')];
    expect(cards.map((c) => c.getAttribute('data-variant'))).toEqual([
      'A',
      'B',
      'C',
      'D',
      'E',
      'F',
    ]);
    for (const c of cards) expect(c.closest('.lab-next')).not.toBeNull();
    // A: swatch button that opens the popover + hex field
    expect(cards[0]!.querySelector('button.lcn-swatch[aria-expanded="false"]')).not.toBeNull();
    expect((cards[0]!.querySelector('.lcn-hex input') as HTMLInputElement).value).toBe('#ff9a2ed9');
    // B: one draggable field with the four channel strips
    expect(cards[1]!.querySelectorAll('.lcd[role="slider"] .lcd-strip')).toHaveLength(4);
    // C: open in its card: four strips under the row
    expect(cards[2]!.querySelectorAll('.lcs-strip[role="slider"]')).toHaveLength(4);
    // no visible words as hints inside the prototypes: only the hex value is text
    for (const c of cards) {
      const proto = c.querySelector('.lcn-row, .lcd, .lcs')!;
      expect(proto.textContent!.replace(/#[0-9a-f]{6,8}/g, '').trim()).toBe('');
    }
    // the Inspector-like rows: one row per variant; C is closed there
    const rows = kind.querySelector('[data-testid="lab-rows-color"]')!;
    expect(rows.querySelectorAll('.rr-field')).toHaveLength(6);
    expect(rows.querySelector('.lcs-strip')).toBeNull();
  });

  it('every colour variant renders normal, disabled and invalid (UL2a5)', () => {
    act(() => root.render(<InputsLabPage />));
    const kind = host.querySelector('section[data-kind="color"]')!;
    expect(
      kind.querySelector('[data-testid="lab-state-switch-color"] [role="tab"]'),
    ).not.toBeNull();
    const states = kind.querySelector('[data-testid="lab-states-color"]')!;
    const trios = [...states.querySelectorAll('.lab-state-trio')];
    expect(trios).toHaveLength(6);
    for (const t of trios) {
      const cells = [...t.querySelectorAll('.lab-state-cell')];
      expect(cells.map((c) => c.getAttribute('data-state'))).toEqual([
        'normal',
        'disabled',
        'invalid',
      ]);
      expect(cells[0]!.querySelector('[data-field-state]')).toBeNull();
      expect(cells[1]!.querySelector('[data-field-state="disabled"]')).not.toBeNull();
      expect(cells[1]!.querySelector('.lfs-warn')).toBeNull();
      // disabled: nothing in the field takes focus or opens
      for (const el of cells[1]!.querySelectorAll<HTMLElement>('button, input, [tabindex]'))
        expect(
          (el as HTMLButtonElement).disabled === true || el.getAttribute('tabindex') === '-1',
        ).toBe(true);
      expect(cells[2]!.querySelector('[data-field-state="invalid"]')).not.toBeNull();
      expect(cells[2]!.querySelector('.lfs-warn')).toBeNull();
    }
  });

  it('the Inputs lab shows the On / Off variants, the stroke column and their states (UL2d)', () => {
    act(() => root.render(<InputsLabPage />));
    const kind = host.querySelector('section[data-kind="toggle"]')!;
    const cards = [...kind.querySelectorAll('.lab-variant[data-variant]')];
    expect(cards.map((c) => c.getAttribute('data-variant'))).toEqual(['A', 'B', 'C']);
    expect(
      cards[0]!.querySelector('button.ltg-switch[role="switch"][aria-checked="true"]'),
    ).not.toBeNull();
    expect(cards[1]!.querySelector('button.ltg-checkbox[role="checkbox"]')).not.toBeNull();
    expect(cards[2]!.querySelector('button.ltg-button[aria-pressed="true"]')).not.toBeNull();
    // no words inside the toggles
    for (const c of cards) expect(c.querySelector('.ltg-row')!.textContent).toBe('');
    // the stroke card: 3 columns of 5 toggles
    const stroke = kind.querySelector('[data-testid="lab-extra-toggle-stroke"]')!;
    expect(stroke.querySelectorAll('.ltg-col:not(.ltg-col-labels) button.ltg')).toHaveLength(15);
    const trios = [...kind.querySelectorAll('[data-testid="lab-states-toggle"] .lab-state-trio')];
    expect(trios).toHaveLength(3);
    for (const t of trios) {
      const [n, d, i] = [...t.querySelectorAll('.lab-state-cell')];
      expect(n!.querySelector('[data-field-state]')).toBeNull();
      expect((d!.querySelector('button.ltg') as HTMLButtonElement).disabled).toBe(true);
      expect(i!.querySelector('[data-field-state="invalid"]')).not.toBeNull();
      expect(i!.querySelector('.lfs-warn')).toBeNull();
    }
  });

  it('the Inputs lab shows the time variants: timecode, frames, timecode + clock (UL2d)', () => {
    act(() => root.render(<InputsLabPage />));
    const kind = host.querySelector('section[data-kind="time"]')!;
    const cards = [...kind.querySelectorAll('.lab-variant[data-variant]')];
    expect(cards.map((c) => c.getAttribute('data-variant'))).toEqual(['A', 'B', 'C']);
    // A: four unit segments of 855 frames at 24 fps
    const segs = [...cards[0]!.querySelectorAll('.ltc .ltc-seg')];
    expect(segs.map((s) => s.getAttribute('data-unit'))).toEqual([
      'hour',
      'minute',
      'second',
      'frame',
    ]);
    expect(segs.map((s) => s.textContent)).toEqual(['00', '00', '35', '15']);
    // B: frames in a number field with the SMPTE readout inside
    expect(cards[1]!.querySelector('.lnf-box')!.textContent).toBe('855F');
    expect(cards[1]!.querySelector('.ltf-smpte')!.textContent).toBe('00:00:35:15');
    // the frame rate picker in every card, not in the Inspector rows
    for (const c of cards) expect(c.querySelector('.ltc-rate [role="tab"]')).not.toBeNull();
    expect(kind.querySelector('[data-testid="lab-rows-time"] .ltc-rate')).toBeNull();
    const trios = [...kind.querySelectorAll('[data-testid="lab-states-time"] .lab-state-trio')];
    expect(trios).toHaveLength(3);
    for (const t of trios) {
      const [, d, i] = [...t.querySelectorAll('.lab-state-cell')];
      expect(d!.querySelector('[data-field-state="disabled"]')).not.toBeNull();
      expect(i!.querySelector('.lfs-warn')).toBeNull();
    }
  });

  it('the colour popover opens inside the look scope (UL2a)', () => {
    act(() => root.render(<InputsLabPage />));
    const swatch = host.querySelector<HTMLButtonElement>('[data-variant="A"] button.lcn-swatch')!;
    act(() => swatch.click());
    const pop = host.querySelector('[data-variant="A"] .lcn-popover[role="dialog"]')!;
    expect(pop.closest('.lab-next')).not.toBeNull();
    expect(pop.querySelectorAll('[role="slider"]')).toHaveLength(3);
    expect(pop.querySelectorAll('.lcn-recent button').length).toBeGreaterThan(0);
  });

  it("colour D opens C's strips, E the hue wheel and F the hue disc in the popover (UL2a2)", () => {
    act(() => root.render(<InputsLabPage />));
    for (const [v, sel, n] of [
      ['D', '.lcs-strip[role="slider"]', 4],
      ['E', '.lcw [role="slider"]', 2],
      ['F', '.lcw-disc[role="slider"], .lcs-strip[role="slider"], .lcn-pick-strip', 3],
    ] as const) {
      const card = host.querySelector(`[data-variant="${v}"]`)!;
      expect(card.querySelector('.lcn-popover')).toBeNull();
      act(() => card.querySelector<HTMLButtonElement>('button.lcn-swatch')!.click());
      const pop = card.querySelector('.lcn-popover[role="dialog"]')!;
      expect(pop.closest('.lab-next')).not.toBeNull();
      expect(pop.querySelectorAll(sel)).toHaveLength(n);
      expect(pop.querySelectorAll('.lcn-recent button').length).toBeGreaterThan(0);
      expect(pop.textContent).toBe('');
    }
  });

  it('the app shell renders', () => {
    act(() => root.render(<App />));
    expect(host.textContent).toContain('UI lab');
    expect(host.querySelector('nav a[href="#inputs"]')).not.toBeNull();
    expect(host.querySelector('section#inputs .lab-variant')).not.toBeNull();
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

  it.each(HEADING_OPTIONS.map((o) => [o.name, o.id] as const))(
    'the Guidelines page renders heading option %s from the URL hash (UL3a)',
    async (_name, opt) => {
      const chosen = LOOK_PRESETS.find((p) => p.name === 'Chosen 2026-12-15')!;
      const look = applyPreset(DEFAULT_LOOK, chosen);
      window.history.replaceState(
        null,
        '',
        composeHash({ page: 'guidelines', opt }, lookToHash(look)),
      );
      act(() => root.render(<App />));
      // the lab sections give way to the guidelines page; the hash keeps route and look
      expect(host.querySelector('section#inputs')).toBeNull();
      expect(window.location.hash).toBe(composeHash({ page: 'guidelines', opt }, lookToHash(look)));
      const checked = host.querySelector('[role="radiogroup"] [aria-checked="true"]')!;
      expect(checked.textContent).toBe(HEADING_OPTIONS.find((o) => o.id === opt)!.name);
      // two widths of the same panel, with the option's class
      for (const w of [320, 240]) {
        const panel = host.querySelector<HTMLElement>(`[data-testid="gl-panel-${w}"]`)!;
        expect(panel.classList.contains(`gl-opt-${opt}`)).toBe(true);
        expect(panel.querySelector('[data-level="panel"] [aria-selected="true"]')).not.toBeNull();
        expect(panel.querySelectorAll('[data-level="section"]').length).toBe(5);
        expect(panel.querySelectorAll('[data-level="group"]').length).toBe(3);
        // one collapsed section; the enable toggles in the Post header and the Bloom group
        expect(panel.querySelectorAll('.gl-chev[aria-expanded="false"]').length).toBe(1);
        expect(panel.querySelectorAll('.gl-sec-head [role="checkbox"]').length).toBe(1);
        expect(panel.querySelectorAll('.gl-grp-head [role="checkbox"]').length).toBe(1);
        // real next inputs
        expect(panel.querySelectorAll('.lnf-box[role="spinbutton"]').length).toBeGreaterThan(10);
        expect(panel.querySelector('[role="switch"]')).not.toBeNull();
        expect(panel.querySelectorAll('.rr-chip').length).toBeGreaterThan(0);
      }
      // the spec table lists the six levels once the variables are read (next frame)
      await act(() => new Promise((r) => requestAnimationFrame(() => r(undefined))));
      expect(host.querySelectorAll('[data-testid="gl-spec"] tbody tr').length).toBe(6);
      window.history.replaceState(null, '', '#');
    },
  );

  it('the nav links to the Guidelines page (UL3a)', () => {
    window.history.replaceState(null, '', '#');
    act(() => root.render(<App />));
    const link = host.querySelector<HTMLAnchorElement>('nav a[href="#guidelines"]')!;
    act(() => link.click());
    expect(host.querySelector('section#guidelines .gl-panel')).not.toBeNull();
    expect(window.location.hash.startsWith('#guidelines&opt=a&')).toBe(true);
    window.history.replaceState(null, '', '#');
  });
});
