// UI10: the usage map's hand-made list is a failing check: the real renderer has none outside the
// kit, a hand-made control is reported, and `handmade-exempt: <reason>` moves one to the exemptions.
import { fileURLToPath, URL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { handmade } from './check-handmade-controls.mjs';
import { buildUsageMap, kitExports, scanFile } from './usage-map.mjs';

const EXPORTS = kitExports('export { Button } from "./Button";');
const scan = (src) => scanFile('x.tsx', src, EXPORTS);

describe('hand-made controls', () => {
  it('the renderer has none outside the kit', () => {
    const root = fileURLToPath(new URL('..', import.meta.url));
    const { own } = handmade(buildUsageMap(root));
    expect(own).toEqual([]);
  });
  it('reports native buttons, widget roles (also tree / treeitem) and clickable divs', () => {
    const src = `export const A = () => <><button>x</button><div role="treeitem" /><div onClick={f} /></>;`;
    expect(scan(src).own.map((o) => o.kind)).toEqual([
      '<button>',
      'role="treeitem" on <div>',
      'clickable <div>',
    ]);
  });
  it('a handmade-exempt marker on the line or the line above exempts it, with its reason', () => {
    const src = [
      'export const A = () => (',
      '  <>',
      '    {/* handmade-exempt: canvas hit area */}',
      '    <div onClick={f} />',
      '    <button>x</button> {/* handmade-exempt: same line */}',
      '    <br />',
      '    <button>y</button>',
      '  </>',
      ');',
    ].join('\n');
    const r = scan(src);
    expect(r.own.map((o) => o.line)).toEqual([7]);
    expect(r.exempt.map((o) => [o.line, o.reason])).toEqual([
      [4, 'canvas hit area'],
      [5, 'same line'],
    ]);
  });
});
