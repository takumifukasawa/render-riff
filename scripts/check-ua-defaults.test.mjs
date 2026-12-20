// UI03: the UA-defaults check finds a turned-off focus ring, native appearance, scrollbar styling,
// the UA resize grip, text fields without spellCheck / autoComplete off, native pickers, a context
// menu path that can show the OS menu and a draggable without a designed preview; it honours the
// `ua-exempt:` marker and the real tree is clean.
import { fileURLToPath, URL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scanSource, scanTree } from './check-ua-defaults.mjs';

const rules = (src, file = 'x.tsx') => scanSource(file, src).map((o) => o.rule);

describe('scanSource (TSX)', () => {
  it('flags outline-none classes, native appearance, scrollbar and resize utilities', () => {
    expect(rules('const a = <div className="p-1 focus:outline-none" />;')).toEqual(['outline']);
    expect(rules('const a = <div className="outline-none" />;')).toEqual(['outline']);
    expect(rules('const a = <div className="appearance-auto" />;')).toEqual(['appearance']);
    expect(rules('const a = <div className="[&::-webkit-scrollbar]:hidden" />;')).toEqual([
      'scrollbar',
    ]);
    expect(
      rules('const a = <textarea className="resize-y" spellCheck={false} autoComplete="off" />;'),
    ).toEqual(['resize']);
  });
  it('leaves ordinary classes and the resize event name alone', () => {
    expect(
      rules(
        "window.addEventListener('resize', on); const a = <div className='appearance-none' />;",
      ),
    ).toEqual([]);
    expect(rules('const a = <div className="focus-visible:ring-1" />;')).toEqual([]);
  });
  it('wants spellCheck={false} and autoComplete="off" on text inputs and textareas', () => {
    expect(rules('const a = <input value="" />;')).toEqual(['spellcheck']);
    expect(rules('const a = <input type="text" spellCheck={false} />;')).toEqual(['spellcheck']);
    expect(rules('const a = <textarea />;')).toEqual(['spellcheck']);
    expect(rules('const a = <input spellCheck={false} autoComplete="off" />;')).toEqual([]);
    expect(rules('const a = <input type="hidden" />;')).toEqual([]);
  });
  it('flags native pickers and media controls', () => {
    expect(rules('const a = <input type="date" />;')).toEqual(['picker']);
    expect(rules('const a = <input type="color" />;')).toEqual(['picker']);
    expect(rules('const a = <progress />;')).toEqual(['picker']);
    expect(rules('const a = <video controls />;')).toEqual(['picker']);
  });
  it('wants a context-menu handler to cancel the OS menu', () => {
    expect(rules('const a = <div onContextMenu={(e) => { open(e); }} />;')).toEqual([
      'contextmenu',
    ]);
    expect(rules('const a = <div onContextMenu={(e) => e.preventDefault()} />;')).toEqual([]);
    expect(
      rules('function on(e) { e.preventDefault(); }\nconst a = <div onContextMenu={on} />;'),
    ).toEqual([]);
    expect(rules("function on(e) { open(e); }\nel.addEventListener('contextmenu', on);")).toEqual([
      'contextmenu',
    ]);
    expect(rules("el.addEventListener('contextmenu', (e) => e.preventDefault());")).toEqual([]);
  });
  it('wants a designed drag preview where an element is draggable', () => {
    expect(rules('const a = <li draggable />;')).toEqual(['dragpreview']);
    expect(rules('const p = { draggable: true };')).toEqual(['dragpreview']);
    expect(rules('const p = { draggable: true }; setDragPreview(e, "n");')).toEqual([]);
    expect(rules('const a = <li draggable={false} />;')).toEqual([]);
  });
  it('wants the designed tab drag preview where the dock is mounted', () => {
    expect(rules('const a = <DockviewReact onReady={f} />;')).toEqual(['dockdrag']);
    expect(
      rules('useEffect(() => installDockDragPreview(), []);\nconst a = <DockviewReact />;'),
    ).toEqual([]);
    expect(rules('const a = <div />;')).toEqual([]);
  });
  it('honours the ua-exempt marker', () => {
    expect(
      rules('// ua-exempt: a third-party widget\nconst a = <div className="outline-none" />;'),
    ).toEqual([]);
  });
});

describe('scanSource (CSS)', () => {
  it('flags outline:none, appearance, scrollbar, resize', () => {
    expect(rules('.a { outline: none; }', 'x.css')).toEqual(['outline']);
    expect(rules('.a::-webkit-scrollbar { width: 4px; }', 'x.css')).toEqual(['scrollbar']);
    expect(rules('.a { appearance: auto; resize: both; }', 'x.css')).toEqual([
      'appearance',
      'resize',
    ]);
  });
  it('ignores comments, appearance:none and resize:none', () => {
    expect(rules('/* outline: none; */ .a { appearance: none; resize: none; }', 'x.css')).toEqual(
      [],
    );
  });
});

describe('the repository', () => {
  it('has no user-agent defaults left on outside the kit', () => {
    expect(scanTree(fileURLToPath(new URL('..', import.meta.url)))).toEqual([]);
  });
});
