import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';

/** Editor look: every colour comes from `--vj-*` CSS variables (see vj.css). */
export const vjTheme = EditorView.theme({
  // Transparent so the visual shows through in overlay mode; readability comes from the
  // per-line background below, not from the editor surface.
  '&': {
    color: 'var(--vj-fg)',
    backgroundColor: 'transparent',
    fontFamily: 'var(--vj-font)',
    fontSize: 'var(--vj-font-size)',
    opacity: 'var(--vj-editor-opacity)',
    height: '100%',
  },
  '.cm-scroller': { fontFamily: 'inherit', lineHeight: 'var(--vj-line-height)' },
  '.cm-content': { caretColor: 'var(--vj-caret)' },
  // Per-line translucent background that hugs the text: `.cm-line` is a block, so
  // `width: fit-content` shrinks it to the text; empty space stays transparent.
  // Empty lines (a lone <br>) get no box.
  '.cm-line': {
    width: 'fit-content',
    backgroundColor: 'var(--vj-line-bg)',
    padding: '0 var(--vj-line-pad)',
    textShadow: 'var(--vj-text-shadow)',
  },
  '.cm-line:has(> br:only-child)': { backgroundColor: 'transparent', padding: '0' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--vj-caret)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground':
    { backgroundColor: 'var(--vj-selection)' },
  '.cm-gutters': {
    backgroundColor: 'transparent',
    color: 'var(--vj-gutter)',
    border: 'none',
    textShadow: 'var(--vj-text-shadow)',
  },
  '.cm-activeLine': { backgroundColor: 'var(--vj-active-line)' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent' },
  '.cm-lintRange-error': {
    backgroundImage: 'none',
    textDecoration: 'underline wavy var(--vj-error-underline)',
    // token-exempt: audience-layer editor theme (CodeMirror), not operator UI
    textUnderlineOffset: '3px',
  },
  '.cm-tooltip': {
    backgroundColor: 'var(--vj-tooltip-bg)',
    color: 'var(--vj-fg)',
    // token-exempt: audience-layer editor theme (CodeMirror), not operator UI
    border: '1px solid var(--vj-gutter)',
  },
});

const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.modifier], color: 'var(--vj-keyword)' },
  { tag: [t.typeName, t.standard(t.typeName)], color: 'var(--vj-type)' },
  { tag: [t.number, t.bool, t.atom], color: 'var(--vj-number)' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: 'var(--vj-comment)' },
  { tag: [t.function(t.variableName), t.standard(t.variableName)], color: 'var(--vj-function)' },
  { tag: [t.meta, t.processingInstruction], color: 'var(--vj-meta)' },
]);

export const vjHighlighting = syntaxHighlighting(highlight);
