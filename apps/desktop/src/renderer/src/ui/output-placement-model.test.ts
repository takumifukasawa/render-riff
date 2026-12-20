import { describe, expect, it } from 'vitest';
import {
  choiceToValue,
  fullscreenButtonLabel,
  showsDragStrip,
  placementOptions,
  placementStatus,
  valueToChoice,
} from './output-placement-model';

describe('output placement picker model', () => {
  it('round-trips choices through select values', () => {
    for (const c of [
      { kind: 'beside' },
      { kind: 'external' },
      { kind: 'display', index: 3 },
    ] as const)
      expect(valueToChoice(choiceToValue(c))).toEqual(c);
    expect(valueToChoice('garbage')).toEqual({ kind: 'beside' });
  });
  it('lists the displays by human label and size', () => {
    const o = placementOptions([
      { index: 0, label: 'Built-in', width: 1512, height: 982, primary: true },
      { index: 1, label: 'Projector', width: 1920, height: 1080, primary: false },
    ]);
    expect(o.map((x) => x.label)).toEqual([
      'Beside the editor',
      'External display (if present)',
      'Display 1: Built-in 1512x982 (primary)',
      'Display 2: Projector 1920x1080',
    ]);
  });
  it('status says when background keeps it off-screen or a choice fell back', () => {
    const base = {
      displays: [],
      settings: { choice: { kind: 'external' as const }, alwaysOnTop: false },
      target: 'beside' as const,
      displayIndex: null,
      fellBack: true,
      background: false,
      manual: 'auto' as const,
      fullscreen: false,
      visible: false,
    };
    expect(placementStatus(base)).toMatch(/not available/);
    expect(placementStatus({ ...base, background: true, target: 'offscreen' })).toMatch(
      /off-screen/,
    );
    expect(placementStatus({ ...base, target: 'display', displayIndex: 1, fellBack: false })).toBe(
      'on display 2',
    );
  });
  it('T423: drag strip only while windowed; the button label says what it will do', () => {
    const st = {
      displays: [],
      settings: { choice: { kind: 'beside' as const }, alwaysOnTop: false },
      target: 'beside' as const,
      displayIndex: null,
      fellBack: false,
      background: false,
      manual: 'auto' as const,
      fullscreen: false,
      visible: true,
    };
    expect(showsDragStrip(st)).toBe(true);
    expect(showsDragStrip({ ...st, target: 'display', displayIndex: 0, fullscreen: true })).toBe(
      false,
    );
    expect(showsDragStrip({ ...st, target: 'offscreen', background: true })).toBe(false);
    expect(showsDragStrip(null)).toBe(false);
    expect(fullscreenButtonLabel(st)).toBe('fullscreen');
    expect(fullscreenButtonLabel({ ...st, fullscreen: true })).toBe('windowed');
    expect(
      placementStatus({
        ...st,
        target: 'display',
        displayIndex: 1,
        manual: 'fullscreen',
        fullscreen: true,
      }),
    ).toBe('fullscreen on display 2');
  });
});
