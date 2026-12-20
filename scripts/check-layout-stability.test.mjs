// UI08: the static layout-stability check refuses a state rule (hover / focus / pressed / selected
// ...) that resizes a box, in CSS and in Tailwind variants; colour / outline / shadow states pass;
// the `layout-exempt:` marker is honoured; the real tree is clean.
import { fileURLToPath, URL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scanCss, scanTree, scanTsx } from './check-layout-stability.mjs';

const css = (src) => scanCss(src).map((o) => o.prop);
const tw = (src) => scanTsx('x.tsx', src).map((o) => o.text);

describe('scanCss', () => {
  it('flags size changes inside a state rule', () => {
    expect(css('.a:hover { font-weight: 600; }')).toEqual(['font-weight']);
    expect(css(".a[aria-selected='true'] { padding: 0 8px; }")).toEqual(['padding']);
    expect(css('.a:focus-visible { border: 2px solid red; }')).toEqual(['border']);
    expect(css(".a[aria-pressed='true'] { border-width: 2px; margin-left: 1px; }")).toEqual([
      'border-width',
      'margin-left',
    ]);
    expect(css('.a:is(:hover, [data-force~="hover"]) { width: 10px; }')).toEqual(['width']);
  });
  it('lets colour, outline, shadow, opacity and transform draw a state', () => {
    expect(
      css(
        '.a:hover { background: red; color: blue; border-color: red; outline: 1px solid red; box-shadow: inset 2px 0 0 red; opacity: .5; transform: rotate(1deg); }',
      ),
    ).toEqual([]);
    expect(css('.a:hover { border: 0; }')).toEqual([]);
  });
  it('ignores rules that name no state, comments and @media nesting is followed', () => {
    expect(css('.a { font-weight: 600; padding: 0; }')).toEqual([]);
    expect(css('/* .a:hover { padding: 0; } */')).toEqual([]);
    expect(css('@media (width < 10px) { .a:hover { padding: 0; } }')).toEqual(['padding']);
  });
  it('honours layout-exempt', () => {
    expect(
      css('.a:hover {\n  /* layout-exempt: same as base */\n  border: 2px solid red;\n}'),
    ).toEqual([]);
  });
});

describe('scanTsx', () => {
  it('flags Tailwind state variants that resize', () => {
    expect(tw('const a = <div className="hover:font-bold" />;')).toEqual(['hover:font-bold']);
    expect(tw('const a = <div className="p-1 aria-selected:px-2 focus:border-2" />;')).toEqual([
      'aria-selected:px-2',
      'focus:border-2',
    ]);
    expect(tw('const a = <div className="data-[state=open]:text-sm" />;')).toEqual([
      'data-[state=open]:text-sm',
    ]);
  });
  it('lets colours, rings and shadows through', () => {
    expect(
      tw(
        'const a = <div className="hover:bg-vj-panel-header hover:border-vj-fg focus:ring-1 hover:shadow-md hover:text-vj-fg" />;',
      ),
    ).toEqual([]);
  });
});

describe('the repository', () => {
  it('has no state rule that resizes a box', () => {
    expect(scanTree(fileURLToPath(new URL('..', import.meta.url)))).toEqual([]);
  });
});
