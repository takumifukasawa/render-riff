import { describe, expect, it } from 'vitest';
import {
  MAX_UI_LAYOUT_BYTES,
  UI_LAYOUT_VERSION,
  assertUiLayout,
  defaultUiLayoutState,
  nextUiLayoutName,
  parseUiLayout,
  parseUiLayoutText,
  serializeUiLayout,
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
    expect(() => assertUiLayout(s)).not.toThrow();
    expect(() => assertUiLayout({ ...s, closed: { show: [5] } })).toThrow();
  });

  it('an oversized file is rejected', () => {
    const big = 'x'.repeat(MAX_UI_LAYOUT_BYTES + 1);
    expect(parseUiLayoutText(big).problem).toBe('too-large');
  });

  it('assertUiLayout accepts a valid state and rejects anything else (IPC save)', () => {
    expect(() => assertUiLayout(defaultUiLayoutState())).not.toThrow();
    expect(() => assertUiLayout({ version: 2, active: 'show', docks: {} })).toThrow();
    expect(() =>
      assertUiLayout({ version: UI_LAYOUT_VERSION, active: 'show', docks: { show: 5 } }),
    ).toThrow();
    const huge = {
      version: UI_LAYOUT_VERSION,
      active: 'show',
      docks: { show: { ...dock(), pad: 'x'.repeat(MAX_UI_LAYOUT_BYTES) } },
    };
    expect(() => assertUiLayout(huge)).toThrow();
  });

  it('F5 toggles between the two named layouts', () => {
    expect(nextUiLayoutName('show')).toBe('production');
    expect(nextUiLayoutName('production')).toBe('show');
  });
});
