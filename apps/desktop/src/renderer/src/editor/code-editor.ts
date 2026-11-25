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
export class CodeEditor {
  private view: EditorView | null = null;
  private applyCb: (text: string) => void = () => {};
  private saveCb: (text: string) => void = () => {};
  private changeCb: (text: string) => void = () => {};

  create(parent: HTMLElement, initialDoc = ''): void {
    if (this.view) throw new Error('CodeEditor already created');
    this.view = new EditorView({
      parent,
      state: EditorState.create({
        doc: initialDoc,
        extensions: [
          editorKeymap(() => ({
            apply: (t) => this.applyCb(t),
            save: (t) => this.saveCb(t),
          })),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) this.changeCb(u.state.doc.toString());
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
        ],
      }),
    });
  }

  private need(): EditorView {
    if (!this.view) throw new Error('CodeEditor not created');
    return this.view;
  }

  /** Replace the whole document, keeping the cursor where possible. Clears diagnostics. */
  setDoc(text: string): void {
    const view = this.need();
    const { main } = view.state.selection;
    const len = text.length;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: text },
      selection: { anchor: Math.min(main.anchor, len), head: Math.min(main.head, len) },
    });
    view.dispatch(setDiagnostics(view.state, []));
  }

  getDoc(): string {
    return this.need().state.doc.toString();
  }

  /** Underline located diagnostics; positionless ones are ignored here (shown in the panel). */
  setDiagnostics(list: readonly EditorDiagnostic[]): void {
    const view = this.need();
    view.dispatch(setDiagnostics(view.state, toLintDiagnostics(list, view.state.doc.length)));
  }

  onApply(cb: (text: string) => void): void {
    this.applyCb = cb;
  }

  onSave(cb: (text: string) => void): void {
    this.saveCb = cb;
  }

  /** Fires after every document change (typing and `setDoc`). */
  onChange(cb: (text: string) => void): void {
    this.changeCb = cb;
  }

  /** The underlying view (tests and focus handling). */
  get editorView(): EditorView {
    return this.need();
  }

  destroy(): void {
    this.view?.destroy();
    this.view = null;
  }
}
