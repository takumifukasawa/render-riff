/** UL1b: the value specs and start values shared by the prototype panel and the compare page. */
import type { FieldPosition } from './NumberFieldNext';
import type { NumberSpec } from './number-field-next-model';

export const SPECS = {
  px: { step: 0.01, snap: 0.5, precision: 2 },
  py: { step: 0.01, snap: 0.5, precision: 2 },
  pz: { step: 0.01, snap: 0.5, precision: 2 },
  rx: { step: 1, snap: 15, precision: 0, unit: '°' },
  ry: { step: 1, snap: 15, precision: 0, unit: '°' },
  rz: { step: 1, snap: 15, precision: 0, unit: '°' },
  scale: { min: 0, step: 0.01, snap: 0.25, precision: 2, unit: '×' },
  rough: { min: 0, max: 1, step: 0.01, snap: 0.1, precision: 2 },
  metal: { min: 0, max: 1, step: 0.01, snap: 0.1, precision: 2 },
  exposure: { min: -5, max: 5, step: 0.01, snap: 0.5, precision: 2, unit: 'EV' },
  speed: { min: 0, max: 4, step: 0.01, snap: 0.25, precision: 2, unit: '×' },
  offset: { step: 0.01, snap: 0.5, precision: 2, unit: 's' },
} satisfies Record<string, NumberSpec>;

export type SpecKey = keyof typeof SPECS;

export const START: Record<SpecKey, number> = {
  px: 0,
  py: 1.2,
  pz: -3.5,
  rx: 0,
  ry: 45,
  rz: 0,
  scale: 1,
  rough: 0.4,
  metal: 0.1,
  exposure: -0.5,
  speed: 1,
  offset: 0,
};

export const AXES = ['X', 'Y', 'Z'] as const;

export const posOf = (i: number, n: number): FieldPosition =>
  n === 1 ? 'single' : i === 0 ? 'start' : i === n - 1 ? 'end' : 'mid';
