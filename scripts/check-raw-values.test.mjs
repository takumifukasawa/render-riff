// UI05: the raw-values check finds colours, palette utilities and px sizes in strings and CSS,
// ignores comments, honours the `token-exempt:` marker, and fails on any offender (no allow-list).
import { describe, expect, it } from 'vitest';
import { offenders, scanSource, scanTree } from './check-raw-values.mjs';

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

describe('offenders', () => {
  it('names every file and rule with the repair hint, nothing for a clean scan', () => {
    expect(offenders({})).toEqual([]);
    const out = offenders({ 'a.tsx': { colour: 2, px: 1 } }, () => ' at line 3');
    expect(out).toHaveLength(2);
    expect(out[0]).toContain('a.tsx: 2 colour offender(s) at line 3');
    expect(out[0]).toContain('-> a raw colour');
  });
  it('the repository has no offender (the allow-list is gone)', () => {
    expect(scanTree('.')).toEqual({});
  });
});
