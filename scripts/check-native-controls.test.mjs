// UI01: the native-control check finds each offender kind, ignores the kit's own parts and
// component props, and compares counts against the allow-list (new = fail, fewer = stale).
import { describe, expect, it } from 'vitest';
import { compare, scanSource, scanTree } from './check-native-controls.mjs';

const rules = (src) => scanSource('x.tsx', src).map((o) => o.rule);

describe('scanSource', () => {
  it('finds select, details, native input types, title on DOM elements, window dialogs', () => {
    expect(rules('const a = <select><option /></select>;')).toEqual(['select']);
    expect(rules('const a = <details><summary>x</summary></details>;')).toEqual(['details']);
    expect(rules('const a = <input type="checkbox" />;')).toEqual(['input']);
    expect(rules("const a = <input type={'range'} min={0} />;")).toEqual(['input']);
    expect(rules('const a = <input type="number" />;')).toEqual(['input']);
    expect(rules('const a = <button title="Save">s</button>;')).toEqual(['title']);
    expect(rules('const a = <svg><rect title="x" /></svg>;')).toEqual(['title']);
    expect(rules('if (window.confirm("sure?")) {}')).toEqual(['dialog']);
    expect(rules('globalThis.alert("x"); window.prompt("y");')).toEqual(['dialog', 'dialog']);
  });
  it('UI04: finds the Electron dialogs of main (open / save / message box, Sync too)', () => {
    expect(rules('await dialog.showOpenDialog(win, o);')).toEqual(['mainDialog']);
    expect(rules('dialog.showSaveDialog(o); dialog.showMessageBox(o);')).toEqual([
      'mainDialog',
      'mainDialog',
    ]);
    expect(rules('dialog.showOpenDialogSync(o); dialog.showErrorBox("a", "b");')).toEqual([
      'mainDialog',
      'mainDialog',
    ]);
    expect(rules('const showOpenDialog = 1; other.showOpenDialog(); dialog.other();')).toEqual([]);
  });
  it('leaves text inputs, component props, svg <title> elements and other calls alone', () => {
    expect(rules('const a = <input type="text" />;')).toEqual([]);
    expect(rules('const a = <input type={kind} />;')).toEqual([]);
    expect(rules('const a = <Panel title="Hierarchy" />;')).toEqual([]);
    expect(rules('const a = <svg><title>Icon</title></svg>;')).toEqual([]);
    expect(rules('const a = <Select options={[]} />; confirm(1);')).toEqual([]);
    expect(rules('const t = { title: "x" }; <div aria-label="x" />;')).toEqual([]);
  });
  it('reports the line', () => {
    expect(scanSource('x.tsx', 'const a = 1;\nconst b = <select />;\n')).toEqual([
      { rule: 'select', line: 2 },
    ]);
  });
});

describe('compare', () => {
  const found = { 'a.tsx': { title: 3 }, 'b.tsx': { select: 1 } };
  it('passes when nothing exceeds the list', () => {
    expect(compare(found, { 'a.tsx': { title: 3 }, 'b.tsx': { select: 1 } })).toEqual({
      fresh: [],
      stale: [],
    });
  });
  it('a new offender (more than listed, or in an unlisted file) fails with the kit hint', () => {
    const { fresh } = compare(found, { 'a.tsx': { title: 2 } });
    expect(fresh).toHaveLength(2);
    expect(fresh[0]).toMatch(/a\.tsx: 1 new title/);
    expect(fresh[0]).toMatch(/Tooltip/);
    expect(fresh[1]).toMatch(/b\.tsx: 1 new select.*kit Select/s);
  });
  it('fewer than listed is stale, not a failure', () => {
    const { fresh, stale } = compare({ 'a.tsx': { title: 1 } }, { 'a.tsx': { title: 3 } });
    expect(fresh).toEqual([]);
    expect(stale).toEqual(['a.tsx: title 3 -> 1']);
  });
});

describe('the repository', () => {
  it('has no offender beyond the allow-list (and none in kit/)', async () => {
    const { readFileSync } = await import('node:fs');
    const allowed = JSON.parse(
      readFileSync('scripts/native-controls-allowlist.json', 'utf8'),
    ).allowed;
    const found = scanTree('.');
    expect(compare(found, allowed).fresh).toEqual([]);
    expect(Object.keys(found).filter((f) => f.includes('/kit/'))).toEqual([]);
  });
});
