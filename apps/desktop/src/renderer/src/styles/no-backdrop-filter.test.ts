import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SELF = fileURLToPath(import.meta.url);
const root = join(dirname(SELF), '..', '..');
// Built from parts so this file itself never contains the literal class names: Tailwind scans
// every source file for class candidates and would otherwise emit the utilities it finds here.
const BANNED = new RegExp(['backdrop', '(filter|blur)'].join('-'));

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

describe('no backdrop filter (ADR 0003)', () => {
  it('renderer sources and CSS never use the backdrop filter property or Tailwind utilities', () => {
    const hits = walk(root)
      .filter((f) => /\.(css|tsx?|html)$/.test(f) && f !== SELF)
      .filter((f) => BANNED.test(readFileSync(f, 'utf8')));
    expect(hits).toEqual([]);
  });

  it('the docking library CSS the editor imports never uses it either (U02)', () => {
    const css = fileURLToPath(import.meta.resolve('dockview-react/dist/styles/dockview.css'));
    expect(BANNED.test(readFileSync(css, 'utf8'))).toBe(false);
  });
});
