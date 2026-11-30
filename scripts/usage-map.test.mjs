// UI07: the usage map of the design reference page is computed from the sources. The extraction
// is pinned on small sources; the repository run checks the facts the page relies on.
import { describe, expect, it } from 'vitest';
import { buildUsageMap, kitExports, scanFile } from './usage-map.mjs';

const KIT = [
  "export { Button, IconButton, type ButtonProps } from './Button';",
  "export type { SelectOption } from './select-model';",
  "export { Select } from './Select';",
  "export { isContextMenuKey } from './menu-model';",
].join('\n');
const EXPORTS = kitExports(KIT);

describe('kitExports', () => {
  it('lists the value exports of kit/index.ts, not the types', () => {
    expect(EXPORTS).toEqual(['Button', 'IconButton', 'Select', 'isContextMenuKey']);
  });
});

describe('scanFile', () => {
  it('counts kit parts by what the file imports from the kit (aliases followed)', () => {
    const src = `import { Button, Select as Pick, type ButtonProps } from '../kit';
import { Other } from './other';
export const A = () => (<div><Button>a</Button><Button>b</Button><Pick options={[]} /><Other /></div>);`;
    expect(scanFile('x.tsx', src, EXPORTS).parts).toEqual({ Button: 2, Select: 1 });
    // an import from a deeper kit file counts too; a non-kit module with the same name does not
    expect(
      scanFile('y.tsx', `import { Button } from '../kit/Button';\nconst a = <Button/>;`, EXPORTS)
        .parts,
    ).toEqual({ Button: 1 });
    expect(
      scanFile('z.tsx', `import { Button } from './my-button';\nconst a = <Button/>;`, EXPORTS)
        .parts,
    ).toEqual({});
  });

  it('counts rr-* classes in strings and templates', () => {
    const src = 'const a = <div className={`rr-row ${x} rr-stack`} data-x="rr-note" />;';
    expect(scanFile('x.tsx', src, EXPORTS).classes).toEqual({
      'rr-row': 1,
      'rr-stack': 1,
      'rr-note': 1,
    });
  });

  it('finds hand-made controls: native elements, widget roles, clickable divs', () => {
    const src = `const a = (<div>
  <button onClick={f}>x</button>
  <input type="text" />
  <input type="hidden" />
  <a>plain</a>
  <div onClick={f}>click</div>
  <ul role="listbox"><li role="option">o</li></ul>
  <div role="presentation" />
</div>);`;
    expect(scanFile('x.tsx', src, EXPORTS).own.map((o) => o.kind)).toEqual([
      '<button>',
      '<input>',
      'clickable <div>',
      'role="listbox" on <ul>',
      'role="option" on <li>',
    ]);
  });

  it('counts own style: inline style props and Tailwind utilities in className', () => {
    const src = `const a = <div style={{ width: w }} className="flex p-2 rr-row text-xs md:gap-1" />;`;
    expect(scanFile('x.tsx', src, EXPORTS).style).toEqual({ inline: 1, utilities: 4 });
  });
});

describe('buildUsageMap (this repository)', () => {
  const map = buildUsageMap('.');
  const panel = (id) => map.panels.find((p) => p.id === id);
  it('lists the kit exports and the panels, without the kit and this page', () => {
    expect(map.parts).toContain('Button');
    expect(map.panels.map((p) => p.id)).not.toContain('kit');
    expect(map.panels.map((p) => p.id)).not.toContain('design-ref');
    for (const id of ['hierarchy', 'inspector', 'project', 'console', 'frame-debugger'])
      expect(panel(id)).toBeDefined();
  });
  it('knows which panels use the kit', () => {
    expect(panel('hierarchy').parts.DropdownMenu).toBeGreaterThan(0);
    expect(panel('project').parts.Button).toBeGreaterThan(0);
    expect(panel('console').parts.Button).toBeGreaterThan(0);
  });
});
