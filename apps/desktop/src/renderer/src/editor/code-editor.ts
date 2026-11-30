import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { bracketMatching, indentOnInput } from '@codemirror/language';
import { lintGutter, setDiagnostics } from '@codemirror/lint';
import { EditorState } from '@codemirror/state';
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import { type EditorDiagnostic, toLintDiagnostics } from './diagnostics';
import { glsl } from './glsl';
import { editorKeymap } from './keymap';
import { vjHighlighting, vjTheme } from './theme';
/** Imperative CodeMirror 6 wrapper. Create once, `destroy()` on unmount (StrictMode-safe). */
export type CodeEditor = {
  view: EditorView | null;
  applyCb: (text: string) => void;
  saveCb: (text: string) => void;
  changeCb: (text: string) => void;
};

export function createCodeEditor(): CodeEditor {
  const self: CodeEditor = {
    view: null,
    applyCb: () => {},
    saveCb: () => {},
    changeCb: () => {},
  };
  return self;
}

export function mountCodeEditor(self: CodeEditor, parent: HTMLElement, initialDoc = ''): void {
  if (self.view) throw new Error('CodeEditor already created');
  self.view = new EditorView({
    parent,
    state: EditorState.create({
      doc: initialDoc,
      extensions: [
        editorKeymap(() => ({
          apply: (t) => self.applyCb(t),
          save: (t) => self.saveCb(t),
        })),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) self.changeCb(u.state.doc.toString());
        }),
        lineNumbers(),
        history(),
        drawSelection(),
        highlightActiveLine(),
        indentOnInput(),
        bracketMatching(),
        lintGutter(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        glsl,
        vjTheme,
        vjHighlighting,
        // UI03: no spellcheck squiggles / autocorrect / autofill tint from the OS in the code editor
        EditorView.contentAttributes.of({
          spellcheck: 'false',
          autocorrect: 'off',
          autocapitalize: 'off',
          autocomplete: 'off',
        }),
      ],
    }),
  });
}

function needCodeEditor(self: CodeEditor): EditorView {
  if (!self.view) throw new Error('CodeEditor not created');
  return self.view;
}

/** Replace the whole document, keeping the cursor where possible. Clears diagnostics. */
export function setDocCodeEditor(self: CodeEditor, text: string): void {
  const view = needCodeEditor(self);
  const { main } = view.state.selection;
  const len = text.length;
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: text },
    selection: { anchor: Math.min(main.anchor, len), head: Math.min(main.head, len) },
  });
  view.dispatch(setDiagnostics(view.state, []));
}

export function getDocCodeEditor(self: CodeEditor): string {
  return needCodeEditor(self).state.doc.toString();
}

/** Underline located diagnostics; positionless ones are ignored here (shown in the panel). */
export function setDiagnosticsCodeEditor(
  self: CodeEditor,
  list: readonly EditorDiagnostic[],
): void {
  const view = needCodeEditor(self);
  view.dispatch(setDiagnostics(view.state, toLintDiagnostics(list, view.state.doc.length)));
}

export function onApplyCodeEditor(self: CodeEditor, cb: (text: string) => void): void {
  self.applyCb = cb;
}

export function onSaveCodeEditor(self: CodeEditor, cb: (text: string) => void): void {
  self.saveCb = cb;
}

/** Fires after every document change (typing and `setDoc`). */
export function onChangeCodeEditor(self: CodeEditor, cb: (text: string) => void): void {
  self.changeCb = cb;
}

/** The underlying view (tests and focus handling). */
export function editorViewCodeEditor(self: CodeEditor): EditorView {
  return needCodeEditor(self);
}

export function destroyCodeEditor(self: CodeEditor): void {
  self.view?.destroy();
  self.view = null;
}
