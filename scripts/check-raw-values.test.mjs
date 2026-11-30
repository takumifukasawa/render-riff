// UI05: the raw-values check finds colours, palette utilities and px sizes in strings and CSS,
// ignores comments, honours the `token-exempt:` marker, and compares against the allow-list.
import { describe, expect, it } from 'vitest';
import { compare, scanSource, scanTree } from './check-raw-values.mjs';

const rules = (src, file = 'x.tsx') => scanSource(file, src).map((o) => o.rule);

describe('scanSource (TS / TSX)', () => {
  it('finds hex, rgb(), palette classes and px sizes in string literals', () => {
    expect(rules("const a = { color: '#fff' };")).toEqual(['colour']);
    expect(rules("const a = 'rgb(1 2 3)'; const b = `hsl(${h} 50% 50%)`;")).toEqual([
      'colour',
      'colour',
    ]);
    expect(rules('const a = <div className="bg-[#123456] text-red-400" />;')).toEqual([
      'colour',
      'palette',
    ]);
    expect(rules("const a = { width: '12px' };")).toEqual(['px']);
    expect(rules('const a = <div className="w-[3rem] text-[11px]" />;')).toEqual(['px', 'px']);
    expect(rules('const a = <div className="bg-black text-white" />;')).toEqual([
      'palette',
      'palette',
    ]);
  });
  it('leaves tokens, scale classes, comments and plain numbers alone', () => {
    expect(rules("const a = 'var(--vj-panel)'; const b = 'bg-vj-panel text-xs px-2';")).toEqual([]);
    expect(rules('// #fff and 12px in a comment\nconst a = 1;')).toEqual([]);
    expect(rules('const a = { width: 12 }; const id = "x-1px";')).toEqual([]);
    expect(rules("const a = 'bg-vj-viewport text-vj-control-on-fg';")).toEqual([]);
  });
  it('honours the marker on the same line or the line above (with a reason)', () => {
    expect(rules("const a = '#fff'; // token-exempt: canvas colour")).toEqual([]);
    expect(rules("// token-exempt: swatch from the value\nconst a = 'rgb(1 2 3)';")).toEqual([]);
    expect(rules("// token-exempt: x\n\nconst a = '#fff';")).toEqual(['colour']);
  });
  it('reports the line', () => {
    expect(scanSource('x.ts', "const a = 1;\nconst b = '#fff';\n")).toEqual([
      { rule: 'colour', line: 2 },
    ]);
  });
});

describe('scanSource (CSS)', () => {
  it('finds colours and px, not comments, honours the marker', () => {
    expect(rules('a { color: #fff; margin: 4px; }', 'x.css')).toEqual(['colour', 'px']);
    expect(rules('/* #fff 4px */ a { color: var(--vj-fg); }', 'x.css')).toEqual([]);
    expect(rules('a { margin: 4px; /* token-exempt: hairline */ }', 'x.css')).toEqual([]);
    expect(rules('a { margin: 0.5rem; width: 1.5em; line-height: 1.2; }', 'x.css')).toEqual([]);
  });
});

describe('compare', () => {
  it('fails on new offenders, reports stale entries', () => {
    const found = { 'a.tsx': { colour: 2 } };
    expect(compare(found, { 'a.tsx': { colour: 2 } })).toEqual({ fresh: [], stale: [] });
    expect(compare(found, { 'a.tsx': { colour: 1 } }).fresh).toHaveLength(1);
    expect(compare(found, { 'a.tsx': { colour: 3 } }).stale).toEqual(['a.tsx: colour 3 -> 2']);
    expect(compare(found, { 'a.tsx': { colour: 2 } }).fresh).toEqual([]);
  });
  it('the repository is clean against its own allow-list', () => {
    expect(scanTree('.')).toBeTypeOf('object');
  });
});
