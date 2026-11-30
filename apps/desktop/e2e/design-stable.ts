// UI08: the generic layout-stability check of the design reference page's "Stability" section.
// A block (kit part or real screen, design-ref/stability*.tsx) is rendered with several texts and
// states; this compares the boxes of its items with the baseline variant (the first text, state
// `default`): nothing moves or resizes beyond TOL px. An item the block lists in `grows` (a slot
// sized by its content) may get wider, but never taller, never moved, never past the frame.
// A new part / screen is covered by adding an entry to design-ref/stability-*.tsx: no edit here.
import type { Page } from '@playwright/test';

export const TOL = 0.5;
type W = {
  __stable: {
    meta: () => unknown;
    measure: (id: string, text: string, state: string) => Promise<unknown>;
  };
};

export type StableBox = { key: string; x: number; y: number; w: number; h: number; grows: boolean };
type Measure = { frame: { w: number; h: number }; boxes: StableBox[] };
export type StableMeta = {
  id: string;
  title: string;
  texts: string[];
  states: string[];
  grows: string | null;
};

export const stableMeta = (page: Page): Promise<StableMeta[]> =>
  page.evaluate(() => (window as unknown as W).__stable.meta() as never);

const measure = (page: Page, id: string, text: string, state: string): Promise<Measure> =>
  page.evaluate(
    ([i, t, s]) => (window as unknown as W).__stable.measure(i!, t!, s!) as never,
    [id, text, state],
  );

/** The differences of a variant from the baseline (empty = stable). */
export function diffBoxes(base: Measure, got: Measure): string[] {
  const out: string[] = [];
  if (base.boxes.length !== got.boxes.length)
    return [`item count ${base.boxes.length} -> ${got.boxes.length}`];
  base.boxes.forEach((b, i) => {
    const g = got.boxes[i]!;
    const bad = (what: string, a: number, c: number) =>
      out.push(`${b.key}: ${what} ${a.toFixed(2)} -> ${c.toFixed(2)}`);
    if (Math.abs(b.x - g.x) > TOL) bad('x', b.x, g.x);
    if (Math.abs(b.y - g.y) > TOL) bad('y', b.y, g.y);
    if (Math.abs(b.h - g.h) > TOL) bad('height', b.h, g.h);
    if (b.grows) {
      if (g.x + g.w > got.frame.w + TOL) bad('right edge past the frame', b.x + b.w, g.x + g.w);
    } else if (Math.abs(b.w - g.w) > TOL) bad('width', b.w, g.w);
  });
  return out;
}

/** Every text x state variant of a block against its baseline; returns the offenders. */
export async function stableOffenders(page: Page, meta: StableMeta): Promise<string[]> {
  const texts = meta.texts;
  const base = await measure(page, meta.id, texts[0]!, 'default');
  const out: string[] = [];
  if (base.boxes.length === 0) return [`${meta.id}: its items selector matches nothing`];
  const variants: [string, string][] = [
    ...texts.slice(1).map((t) => [t, 'default'] as [string, string]),
    ...meta.states.map((s) => [texts[0]!, s] as [string, string]),
    // a state with the longest text: the worst case of both axes
    ...meta.states.map((s) => [texts[2] ?? texts[0]!, s] as [string, string]),
  ];
  for (const [text, state] of variants) {
    const got = await measure(page, meta.id, text, state);
    for (const d of diffBoxes(base, got))
      out.push(`${meta.id} [text=${JSON.stringify(text.slice(0, 24))} state=${state}] ${d}`);
  }
  await measure(page, meta.id, texts[0]!, 'default');
  return out;
}
