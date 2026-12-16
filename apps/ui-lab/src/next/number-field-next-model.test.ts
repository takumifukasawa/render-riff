import { describe, expect, it } from 'vitest';
import {
  barGeometry,
  dragExp,
  dyForSpeedExp,
  newSpeedState,
  speedAt,
  dragRate,
  evalExpression,
  pressMode,
  rebasesVertical,
  gaugePos,
  keyStepValue,
  SPEED_DEAD_PX,
  SPEED_DECADE_PX,
  speedExp,
  speedFactor,
  stepValue,
  tickGap,
  type NumberSpec,
} from './number-field-next-model';

const unit: NumberSpec = { min: 0, max: 1, step: 0.01, snap: 0.1, precision: 2 };
const ev: NumberSpec = { min: -5, max: 5, step: 0.01, snap: 0.5, precision: 2 };
const free: NumberSpec = { step: 0.01, snap: 0.5, precision: 2 };

describe('barGeometry', () => {
  it('grows from 0 to the value', () => {
    expect(barGeometry(unit, 0.4)).toMatchObject({ valuePct: 40, left: 0, width: 40 });
  });
  it('a negative value grows left from 0 and shows the zero line', () => {
    const g = barGeometry(ev, -2);
    expect(g?.left).toBeCloseTo(30);
    expect(g?.width).toBeCloseTo(20);
    expect(g?.zeroPct).toBeCloseTo(50);
    expect(g?.showZero).toBe(true);
  });
  it('no bar without a range', () => {
    expect(barGeometry(free, 1)).toBeNull();
  });
});

describe('drag speed and rate (UL1e: continuous)', () => {
  it('a horizontal drag stays x1 inside the dead zone', () => {
    expect(speedExp(0, {})).toBe(0);
    expect(speedExp(SPEED_DEAD_PX, {})).toBe(0);
    expect(speedExp(-SPEED_DEAD_PX, {})).toBe(0);
    expect(speedFactor(3, {})).toBe(1);
  });
  it('one decade per SPEED_DECADE_PX beyond the dead zone: up faster, down slower', () => {
    expect(SPEED_DECADE_PX).toBe(40);
    expect(speedFactor(-(SPEED_DEAD_PX + 40), {})).toBeCloseTo(10);
    expect(speedFactor(SPEED_DEAD_PX + 40, {})).toBeCloseTo(0.1);
    expect(speedFactor(-(SPEED_DEAD_PX + 20), {})).toBeCloseTo(Math.sqrt(10));
    // continuous: a pixel more changes the speed a little, not by a step
    const a = speedFactor(-(SPEED_DEAD_PX + 30), {});
    const b = speedFactor(-(SPEED_DEAD_PX + 31), {});
    expect(b / a).toBeCloseTo(10 ** (1 / 40));
  });
  it('clamps to x0.01..x100', () => {
    expect(speedFactor(-1000, {})).toBeCloseTo(100);
    expect(speedFactor(1000, {})).toBeCloseTo(0.01);
  });
  it('Shift x10 / Alt x0.1 multiply on top', () => {
    expect(speedFactor(0, { shift: true })).toBeCloseTo(10);
    expect(speedFactor(0, { alt: true })).toBeCloseTo(0.1);
    expect(speedFactor(-1000, { shift: true })).toBeCloseTo(1000);
    expect(speedFactor(SPEED_DEAD_PX + 40, { alt: true })).toBeCloseTo(0.01);
  });
  it('a bar field moves its range across its width at x1', () => {
    expect(dragRate(unit, 100, 1)).toBeCloseTo(0.01);
    expect(dragRate(unit, 100, 10)).toBeCloseTo(0.1);
    expect(dragRate(free, 100, 0.1)).toBeCloseTo(0.001);
  });
  it('the tick spacing follows the factor (8 px at x1, halves per decade faster) within 3..32 px', () => {
    expect(tickGap(0)).toBe(8);
    expect(tickGap(1)).toBeCloseTo(4);
    expect(tickGap(-1)).toBeCloseTo(16);
    expect(tickGap(-0.5)).toBeCloseTo(8 * Math.SQRT2);
    expect(tickGap(5)).toBe(3);
    expect(tickGap(-5)).toBe(32);
  });
  it('the gauge position: centre = x1, top = x1000, bottom = x0.001', () => {
    expect(gaugePos(0)).toBe(0.5);
    expect(gaugePos(3)).toBe(0);
    expect(gaugePos(-3)).toBe(1);
    // Shift on top of the fastest vertical speed still moves the marker (UL2a5)
    expect(gaugePos(3)).toBeLessThan(gaugePos(2));
    expect(gaugePos(1.5)).toBe(0.25);
    expect(gaugePos(4)).toBe(0);
  });
});

describe('scale keys fix the speed (UL2a6)', () => {
  it('with Shift / Alt held the vertical offset is ignored', () => {
    for (const dy of [-300, -50, 0, 12, 300]) {
      expect(10 ** dragExp(dy, 1)).toBeCloseTo(10);
      expect(10 ** dragExp(dy, -1)).toBeCloseTo(0.1);
    }
  });
  it('without a key it is the vertical rule', () => {
    expect(dragExp(-(SPEED_DEAD_PX + 40), 0)).toBeCloseTo(1);
    expect(dragExp(0, 0)).toBe(0);
  });
  it('releasing a key re-bases the vertical origin (x1 at the release point)', () => {
    expect(rebasesVertical(1, 0)).toBe(true);
    expect(rebasesVertical(-1, 0)).toBe(true);
    expect(rebasesVertical(0, 1)).toBe(false);
    expect(rebasesVertical(0, 0)).toBe(false);
    // y0 = pointer y at release: the offset from there is 0, so the speed is x1
    const y0 = 500;
    const y = 380;
    expect(dragExp(y - y0, 0)).toBeGreaterThan(0.5);
    expect(dragExp(y - y, 0)).toBe(0);
  });
});

describe('pressMode', () => {
  it('near the value line is relative, away is absolute; no bar is relative', () => {
    expect(pressMode(unit, 0.5, 52, { left: 0, width: 100 })).toBe('relative');
    expect(pressMode(unit, 0.5, 90, { left: 0, width: 100 })).toBe('absolute');
    expect(pressMode(free, 0.5, 90, { left: 0, width: 100 })).toBe('relative');
  });
});

describe('stepValue', () => {
  it('steps and clamps', () => {
    expect(stepValue(unit, 0.995, 1)).toBe(1);
    expect(stepValue(free, 1, -1)).toBeCloseTo(0.9);
  });
});

describe('evalExpression', () => {
  it('reads arithmetic in x', () => {
    expect(evalExpression('x * 2 + 1', 3)).toBe(7);
    expect(evalExpression('-(x - 1) ^ 2', 3)).toBe(-4);
    expect(evalExpression('sqrt(16) + pi * 0', 0)).toBe(4);
    expect(evalExpression('max(x, 10) / 4', 2)).toBe(2.5);
    expect(evalExpression('1.5e1', 0)).toBe(15);
  });
  it('refuses what it cannot read', () => {
    expect(evalExpression('', 0)).toBeNull();
    expect(evalExpression('x +', 0)).toBeNull();
    expect(evalExpression('alert(1)', 0)).toBeNull();
    expect(evalExpression('1 / 0', 0)).toBeNull();
  });
});

describe('keyStepValue (focused ↑ ↓, Tweeq)', () => {
  it('step, snap (Shift) and fine (Alt)', () => {
    expect(keyStepValue(unit, 0.5, 1, 'step')).toBeCloseTo(0.51);
    expect(keyStepValue(unit, 0.5, 1, 'snap')).toBeCloseTo(0.6);
    expect(keyStepValue(unit, 0.5, -1, 'fine')).toBeCloseTo(0.499);
    expect(keyStepValue(free, 2, -1, 'snap')).toBeCloseTo(1.5);
    expect(keyStepValue(unit, 0.95, 1, 'snap')).toBe(1);
  });
});

describe('Ctrl freezes the vertical speed (UL2d3)', () => {
  const y0 = 500;
  it('dyForSpeedExp inverts the vertical rule', () => {
    for (const e of [-2, -1.3, 0, 0.7, 2]) expect(speedExp(dyForSpeedExp(e), {})).toBeCloseTo(e);
  });
  it('Ctrl down freezes the speed and ignores further vertical movement', () => {
    let st = newSpeedState(y0);
    const r1 = speedAt(st, y0 + dyForSpeedExp(0.5), 0, false);
    expect(r1.exp).toBeCloseTo(0.5);
    st = r1.st;
    const r2 = speedAt(st, y0 + dyForSpeedExp(0.5), 0, true);
    expect(r2.frozen).toBe(true);
    const r3 = speedAt(r2.st, y0 + 300, 0, true);
    expect(r3.exp).toBeCloseTo(0.5);
    const r4 = speedAt(r3.st, y0 - 300, 0, true);
    expect(r4.exp).toBeCloseTo(0.5);
  });
  it('Shift / Alt multiply on top while Ctrl is held', () => {
    const f = speedAt(newSpeedState(y0), y0 + dyForSpeedExp(0.5), 0, true);
    expect(speedAt(f.st, y0, 1, true).exp).toBeCloseTo(1.5);
    expect(speedAt(f.st, y0, -1, true).exp).toBeCloseTo(-0.5);
  });
  it('release re-bases at the pointer: the speed continues from the frozen value', () => {
    const f = speedAt(newSpeedState(y0), y0 + dyForSpeedExp(0.5), 0, true);
    const away = speedAt(f.st, y0 - 250, 0, true);
    const rel = speedAt(away.st, y0 - 250, 0, false);
    expect(rel.frozen).toBe(false);
    expect(rel.exp).toBeCloseTo(0.5);
    // moving on from there follows the vertical rule relative to the new origin
    expect(speedAt(rel.st, y0 - 250 - SPEED_DECADE_PX, 0, false).exp).toBeCloseTo(1.5);
  });
  it('without Ctrl nothing changes (scale key alone is exact, release re-bases to x1)', () => {
    const a = speedAt(newSpeedState(y0), y0 - 100, 1, false);
    expect(a.exp).toBe(1);
    const b = speedAt(a.st, y0 - 100, 0, false);
    expect(b.exp).toBe(0);
  });
});
