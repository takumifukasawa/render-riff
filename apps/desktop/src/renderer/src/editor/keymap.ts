import { Prec } from '@codemirror/state';
import { keymap, type EditorView } from '@codemirror/view';

export interface EditorCallbacks {
  apply: (text: string) => void;
  save: (text: string) => void;
}

/**
 * Cmd/Ctrl+Enter applies; Cmd/Ctrl+S saves only. Both return true so CodeMirror calls
 * preventDefault (no browser default for Cmd+S, no newline for Cmd+Enter).
 */
export function editorKeymap(cb: () => EditorCallbacks) {
  const apply = (view: EditorView): boolean => {
    cb().apply(view.state.doc.toString());
    return true;
  };
  const save = (view: EditorView): boolean => {
    cb().save(view.state.doc.toString());
    return true;
  };
  return Prec.highest(
    keymap.of([
      { key: 'Meta-Enter', run: apply },
      { key: 'Ctrl-Enter', run: apply },
      { key: 'Meta-s', run: save },
      { key: 'Ctrl-s', run: save },
    ]),
  );
}
