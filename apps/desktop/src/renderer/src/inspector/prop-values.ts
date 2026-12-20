/**
 * SB03: the pure part of a project component's prop rows (EntityRows.tsx `PropControl`): colour
 * text, number range, ref picker options. Plain functions.
 */
import { hasComponent, type Entity, type PropMeta } from '@render-riff/scene';

const hex2 = (v: number): string =>
  Math.round(Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0)) * 255)
    .toString(16)
    .padStart(2, '0');

/** `#rrggbb` of a colour prop (sRGB-authored 0..1, clamped). */
export function hexOfColor(c: readonly unknown[]): string {
  return `#${[0, 1, 2].map((i) => hex2(typeof c[i] === 'number' ? (c[i] as number) : 0)).join('')}`;
}

/** The colour prop value of a `#rrggbb` (0..1, 4 decimals). */
export function colorOfHex(hex: string): [number, number, number] {
  const n = (i: number) =>
    Math.round((parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16) / 255) * 1e4) / 1e4;
  return [n(0), n(1), n(2)];
}

/** A typed / dragged number of prop `m` kept within its range. */
export function clampProp(m: Pick<PropMeta, 'min' | 'max'>, v: number): number {
  let out = v;
  if (m.min !== undefined) out = Math.max(m.min, out);
  if (m.max !== undefined) out = Math.min(m.max, out);
  return out;
}

/** The drag step / shown decimals of a number prop (its `step`, else from its range). */
export function numberStepOf(m: Pick<PropMeta, 'min' | 'max' | 'step'>): number {
  if (m.step !== undefined && m.step > 0) return m.step;
  if (m.min !== undefined && m.max !== undefined && m.max > m.min) return (m.max - m.min) / 200;
  return 0.01;
}

/**
 * What a ref prop's picker offers: `ref(Entity)` = every other entity, `ref(<component>)` = the
 * entities that carry that component type (the owner too: a component may point at a sibling).
 */
export function refOptions(
  m: Pick<PropMeta, 'target'>,
  entities: readonly Entity[],
  self: string,
): Entity[] {
  const t = m.target;
  if (t?.kind === 'component') return entities.filter((e) => hasComponent(e, t.type));
  return entities.filter((e) => e.id !== self);
}
