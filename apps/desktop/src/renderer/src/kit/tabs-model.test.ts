import { describe, expect, it } from 'vitest';
import { tabFocusIndex } from './tabs-model';
import { HOVER_DELAY_MS, FOCUS_DELAY_MS, tooltipDelay } from './tooltip-model';

describe('tabs / tooltip models', () => {
  it('Left / Right wrap over enabled tabs, Home / End, other keys are not movement', () => {
    const en = [true, false, true];
    expect(tabFocusIndex(en, 0, 'ArrowRight')).toBe(2);
    expect(tabFocusIndex(en, 2, 'ArrowRight')).toBe(0);
    expect(tabFocusIndex(en, 0, 'ArrowLeft')).toBe(2);
    expect(tabFocusIndex(en, 2, 'Home')).toBe(0);
    expect(tabFocusIndex(en, 0, 'End')).toBe(2);
    expect(tabFocusIndex(en, 0, 'ArrowDown')).toBeNull();
  });
  it('keyboard focus shows a tooltip sooner than a hover', () => {
    expect(tooltipDelay('hover')).toBe(HOVER_DELAY_MS);
    expect(tooltipDelay('focus')).toBe(FOCUS_DELAY_MS);
    expect(FOCUS_DELAY_MS).toBeLessThan(HOVER_DELAY_MS);
  });
});
