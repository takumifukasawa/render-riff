import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// TP1: the panel look is CSS; these pin the rules jsdom cannot compute (the rendered sizes are
// measured in e2e/timeline-panel.spec.ts).
const kit = readFileSync(join(import.meta.dirname, '../kit/kit.css'), 'utf8');
const tokens = readFileSync(join(import.meta.dirname, '../styles/vj-tokens.css'), 'utf8');
const block = (sel: string): string => {
  const at = kit.indexOf(`${sel} {`);
  expect(at, sel).toBeGreaterThan(-1);
  return kit.slice(at, kit.indexOf('}', at));
};

describe('TP1: Timeline panel look', () => {
  it('the panel root is on the type scale (not the inherited page size)', () => {
    expect(block('.rr-timeline')).toContain('font-size: var(--vj-text-size)');
    expect(tokens).toMatch(/--vj-text-size: var\(--vj-type-size-xs\)/); // K1: the guideline's 11 px
  });
  it('the playhead has a head that takes no layout space', () => {
    const head = block('.rr-tl-playhead::before');
    expect(head).toContain('position: absolute');
    expect(head).toContain('--vj-size-timeline-playhead-head');
    expect(head).toContain('--vj-timeline-playhead');
  });
  it('the end line colour differs from the playhead and its label does not take pointer events', () => {
    expect(tokens).toMatch(/--vj-timeline-end: var\(--vj-panel-fg-muted\)/);
    expect(tokens).toMatch(/--vj-timeline-playhead: var\(--vj-state-danger-border\)/);
    expect(block('.rr-tl-end-label')).toContain('pointer-events: none');
  });
});
