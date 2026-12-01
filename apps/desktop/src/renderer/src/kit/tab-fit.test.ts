import { describe, expect, it } from 'vitest';
import { fitChips, fitTabs } from './tab-fit';

describe('fitTabs (function tabs overflow, U05)', () => {
  it('everything fits: all visible, no overflow', () => {
    expect(fitTabs([50, 50, 50], 150, 30, 0)).toEqual({ visible: [0, 1, 2], hidden: [] });
  });

  it('too wide: leading tabs that fit next to the More button, the rest overflow', () => {
    expect(fitTabs([50, 50, 50, 50], 150, 30, 0)).toEqual({ visible: [0, 1], hidden: [2, 3] });
  });

  it('the active tab is always shown, replacing the last fitting ones', () => {
    expect(fitTabs([50, 50, 50, 50], 150, 30, 3)).toEqual({ visible: [0, 3], hidden: [1, 2] });
    expect(fitTabs([50, 50, 50, 90], 150, 30, 3)).toEqual({ visible: [3], hidden: [0, 1, 2] });
  });

  it('even an active tab wider than the strip stays visible', () => {
    expect(fitTabs([50, 500, 50], 120, 30, 1)).toEqual({ visible: [1], hidden: [0, 2] });
  });

  it('no tabs / unknown active', () => {
    expect(fitTabs([], 100, 30, 0)).toEqual({ visible: [], hidden: [] });
    expect(fitTabs([80, 80], 100, 30, -1)).toEqual({ visible: [0], hidden: [1] });
  });
});

describe('fitChips (header status chips, UI12)', () => {
  const full = [100, 80, 120];
  const short = [40, 40, 40];
  const rank = [3, 1, 2];
  it('everything fits in full text: nothing shortened', () => {
    expect(fitChips(full, short, 320, 50, rank, 10)).toEqual({ short: false, hidden: [] });
  });
  it('the gaps count: 300 of text + 20 of gaps does not fit 310', () => {
    expect(fitChips(full, short, 310, 50, rank, 10).short).toBe(true);
  });
  it('too wide for the full text: every chip shortens to its label', () => {
    expect(fitChips(full, short, 140, 50, rank, 10)).toEqual({ short: true, hidden: [] });
  });
  it('too wide even shortened: the lowest rank goes into More first (a fault stays)', () => {
    // 3 x 40 + 2 gaps = 140 > 110; hide chip 1 (rank 1): 40 + 40 + More 50 + 2 gaps = 150 > 110;
    // then chip 2 (rank 2): 40 + More 50 + 1 gap = 100
    expect(fitChips(full, short, 110, 50, rank, 10)).toEqual({ short: true, hidden: [1, 2] });
  });
  it('equal ranks: the later chip goes first', () => {
    expect(fitChips(full, short, 110, 50, [1, 1, 1], 10)).toEqual({ short: true, hidden: [1, 2] });
  });
  it('no room at all: everything is in More', () => {
    expect(fitChips(full, short, 10, 50, rank, 10)).toEqual({ short: true, hidden: [0, 1, 2] });
  });
});
