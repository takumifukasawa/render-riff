import { describe, expect, it } from 'vitest';
import {
  barGeometry,
  dragRate,
  evalExpression,
  pressMode,
  keyStepValue,
  stepValue,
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

describe('dragRate', () => {
  it('a bar field moves its range across its width at x1', () => {
    expect(dragRate(unit, 100, 1)).toBeCloseTo(0.01);
    expect(dragRate(unit, 100, 10)).toBeCloseTo(0.1);
    expect(dragRate(free, 100, 0.1)).toBeCloseTo(0.001);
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

describe('keyStepValue (focused ↑ ↓)', () => {
  it('step, snap (Shift) and fine (Alt)', () => {
    expect(keyStepValue(unit, 0.5, 1, 'step')).toBeCloseTo(0.51);
    expect(keyStepValue(unit, 0.5, 1, 'snap')).toBeCloseTo(0.6);
    expect(keyStepValue(unit, 0.5, -1, 'fine')).toBeCloseTo(0.499);
    expect(keyStepValue(free, 2, -1, 'snap')).toBeCloseTo(1.5);
    expect(keyStepValue(unit, 0.95, 1, 'snap')).toBe(1);
  });
});
