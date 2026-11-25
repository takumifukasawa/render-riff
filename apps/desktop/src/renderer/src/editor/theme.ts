import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';

/** Editor look: every colour comes from `--vj-*` CSS variables (see vj.css). */
export const vjTheme = EditorView.theme({
  '&': {
    color: 'var(--vj-fg)',
    backgroundColor: 'var(--vj-bg)',
    fontFamily: 'var(--vj-font)',
    fontSize: 'var(--vj-font-size)',
    height: '100%',
  },
  '.cm-scroller': { fontFamily: 'inherit', lineHeight: '1.5' },
  '.cm-content': { caretColor: 'var(--vj-caret)' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--vj-caret)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground':
    { backgroundColor: 'var(--vj-selection)' },
  '.cm-gutters': {
    backgroundColor: 'var(--vj-bg)',
    color: 'var(--vj-gutter)',
    border: 'none',
  },
  '.cm-activeLine': { backgroundColor: 'var(--vj-active-line)' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent' },
  '.cm-tooltip': {
    backgroundColor: 'var(--vj-tooltip-bg)',
    color: 'var(--vj-fg)',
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
