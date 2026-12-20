import { describe, expect, it } from 'vitest';
import {
  MAX_UI_LAYOUT_BYTES,
  UI_LAYOUT_VERSION,
  defaultUiLayoutState,
  nextUiLayoutName,
  parseUiLayout,
  parseUiLayoutText,
  serializeUiLayout,
  uiLayoutBytes,
  validUiLayout,
  type UiLayoutState,
} from './ui-layout';

const dock = (component = 'code') => ({
  grid: { root: { type: 'branch', data: [] }, width: 800, height: 600, orientation: 'HORIZONTAL' },
  panels: { [component]: { id: component, contentComponent: component, title: 'Code' } },
});

describe('ui layout state (U02)', () => {
  it('round-trips through serialize / parse', () => {
    const s: UiLayoutState = {
      version: UI_LAYOUT_VERSION,
      active: 'production',
      docks: { production: dock(), show: dock('controls') },
    };
    const back = parseUiLayoutText(serializeUiLayout(s));
    expect(back.problem).toBeNull();
    expect(back.state).toEqual(s);
  });

  it('the default is the Production layout with no saved docks (U07)', () => {
    expect(defaultUiLayoutState()).toEqual({
      version: UI_LAYOUT_VERSION,
      active: 'production',
      docks: {},
    });
  });

  it('an unknown version falls back to the default and says so', () => {
    const r = parseUiLayout({ version: 999, active: 'production', docks: {} });
    expect(r.problem).toBe('unknown-version');
    expect(r.state).toEqual(defaultUiLayoutState());
  });

  it('corrupt text / shapes fall back to the default', () => {
    for (const raw of ['{not json', 'null', '[]', '"x"']) {
      const r = parseUiLayoutText(raw);
      expect(r.problem, raw).toBe('corrupt');
      expect(r.state).toEqual(defaultUiLayoutState());
    }
    expect(parseUiLayout({ version: UI_LAYOUT_VERSION, active: 'nope', docks: {} }).problem).toBe(
      'corrupt',
    );
  });

  it('a bad dock entry is dropped, the rest is kept', () => {
    const r = parseUiLayout({
      version: UI_LAYOUT_VERSION,
      active: 'production',
      docks: { production: dock(), show: { grid: 1 }, bogus: dock() },
    });
    expect(r.problem).toBe('corrupt');
    expect(r.state).toEqual({
      version: UI_LAYOUT_VERSION,
      active: 'production',
      docks: { production: dock() },
    });
  });

  it('the closed panels of each layout round-trip; a bad list is dropped (U07)', () => {
    const s: UiLayoutState = {
      version: UI_LAYOUT_VERSION,
      active: 'production',
      docks: { production: dock() },
      closed: { production: ['console', 'assets'], show: [] },
    };
    const back = parseUiLayoutText(serializeUiLayout(s));
    expect(back.problem).toBeNull();
    expect(back.state).toEqual(s);
    for (const bad of [{ production: 'console' }, { production: ['Bad Id'] }, { nope: [] }, 3]) {
      const r = parseUiLayout({ ...s, closed: bad });
      expect(r.problem, JSON.stringify(bad)).toBe('corrupt');
      expect(r.state.docks).toEqual(s.docks);
    }
    expect(() => validUiLayout(s)).not.toThrow();
    expect(() => validUiLayout({ ...s, closed: { show: [5] } })).toThrow();
  });

  it('an oversized file is rejected', () => {
    const big = 'x'.repeat(MAX_UI_LAYOUT_BYTES + 1);
    expect(parseUiLayoutText(big).problem).toBe('too-large');
  });

  it('validUiLayout accepts a valid state and rejects anything else (IPC save)', () => {
    expect(() => validUiLayout(defaultUiLayoutState())).not.toThrow();
    expect(() => validUiLayout({ version: 2, active: 'show', docks: {} })).toThrow();
    expect(() =>
      validUiLayout({ version: UI_LAYOUT_VERSION, active: 'show', docks: { show: 5 } }),
    ).toThrow();
    const huge = {
      version: UI_LAYOUT_VERSION,
      active: 'show',
      docks: { show: { ...dock(), pad: 'x'.repeat(MAX_UI_LAYOUT_BYTES) } },
    };
    expect(() => validUiLayout(huge)).toThrow();
  });

  it('validUiLayout returns the normalised state: unknown top-level keys are not written (V03)', () => {
    const raw = {
      ...defaultUiLayoutState(),
      junk: 'x'.repeat(5 * MAX_UI_LAYOUT_BYTES),
      docks: { show: dock() },
    };
    const s = validUiLayout(raw);
    expect('junk' in s).toBe(false);
    expect(s).toEqual({ ...defaultUiLayoutState(), docks: { show: dock() } });
  });

  it('the size cap counts UTF-8 bytes, not UTF-16 units (V03)', () => {
    expect(uiLayoutBytes('ab')).toBe(2);
    expect(uiLayoutBytes('\u3042')).toBe(3);
    // Under the cap in string length, over it in bytes.
    const title = '\u3042'.repeat(Math.ceil(MAX_UI_LAYOUT_BYTES / 2));
    const s = { ...defaultUiLayoutState(), docks: { show: { ...dock(), title } } };
    expect(serializeUiLayout(s as UiLayoutState).length).toBeLessThan(MAX_UI_LAYOUT_BYTES);
    expect(() => validUiLayout(s)).toThrow(/too-large/);
    expect(parseUiLayoutText(serializeUiLayout(s as UiLayoutState)).problem).toBe('too-large');
  });

  it('F5 toggles between the two named layouts', () => {
    expect(nextUiLayoutName('show')).toBe('production');
    expect(nextUiLayoutName('production')).toBe('show');
  });
});
