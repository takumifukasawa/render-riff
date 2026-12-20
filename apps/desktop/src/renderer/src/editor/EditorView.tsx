import { useEffect, useRef } from 'react';
import {
  CodeEditor,
  createCodeEditor,
  mountCodeEditor,
  onApplyCodeEditor,
  onSaveCodeEditor,
  onChangeCodeEditor,
  setDiagnosticsCodeEditor,
  destroyCodeEditor,
  getDocCodeEditor,
  setDocCodeEditor,
} from './code-editor';
import type { EditorDiagnostic } from './diagnostics';
import './vj.css';

export interface EditorViewProps {
  /** Text loaded from disk; replacing it (e.g. external change) reloads the editor without applying. */
  doc: string;
  diagnostics: readonly EditorDiagnostic[];
  onApply: (text: string) => void;
  onSave: (text: string) => void;
  /** Called with the full text after every change (typing or reload). */
  onChange?: (text: string) => void;
  /** Bump to force the editor to take `doc` even if the prop text is unchanged. */
  reloadKey?: number;
  /**
   * Which document this is (the active editable function). When it changes, `diagnostics` are
   * re-applied after the new doc is taken (loading a doc clears the underlines).
   */
  docKey?: string;
}

/** Mounts a CodeEditor. Creation and destruction are paired in one effect (StrictMode-safe). */
export function EditorView({
  doc,
  diagnostics,
  onApply,
  onSave,
  onChange,
  reloadKey,
  docKey,
}: EditorViewProps) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<CodeEditor | null>(null);
  const latest = useRef({ doc, diagnostics, onApply, onSave, onChange });
  useEffect(() => {
    latest.current = { doc, diagnostics, onApply, onSave, onChange };
  });

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const ed = createCodeEditor();
    mountCodeEditor(ed, el, latest.current.doc);
    onApplyCodeEditor(ed, (t) => latest.current.onApply(t));
    onSaveCodeEditor(ed, (t) => latest.current.onSave(t));
    onChangeCodeEditor(ed, (t) => latest.current.onChange?.(t));
    setDiagnosticsCodeEditor(ed, latest.current.diagnostics);
    editor.current = ed;
    return () => {
      destroyCodeEditor(ed);
      editor.current = null;
    };
  }, []);

  const shownKey = useRef(docKey);
  useEffect(() => {
    const ed = editor.current;
    if (!ed) return;
    const switched = shownKey.current !== docKey;
    if (getDocCodeEditor(ed) !== doc) {
      setDocCodeEditor(ed, doc);
      if (switched) setDiagnosticsCodeEditor(ed, latest.current.diagnostics);
    }
    shownKey.current = docKey;
  }, [doc, reloadKey, docKey]);

  useEffect(() => {
    if (editor.current) setDiagnosticsCodeEditor(editor.current, diagnostics);
  }, [diagnostics]);

  return <div ref={host} className="h-full min-h-0" />;
}
