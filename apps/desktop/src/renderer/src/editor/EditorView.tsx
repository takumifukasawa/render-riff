import { useEffect, useRef } from 'react';
import { CodeEditor } from './code-editor';
import type { EditorDiagnostic } from './diagnostics';
import './vj.css';

export interface EditorViewProps {
  /** Text loaded from disk; replacing it (e.g. external change) reloads the editor without applying. */
  doc: string;
  diagnostics: readonly EditorDiagnostic[];
  onApply: (text: string) => void;
  onSave: (text: string) => void;
}

/** Mounts a CodeEditor. Creation and destruction are paired in one effect (StrictMode-safe). */
export function EditorView({ doc, diagnostics, onApply, onSave }: EditorViewProps) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<CodeEditor | null>(null);
  const latest = useRef({ doc, diagnostics, onApply, onSave });
  useEffect(() => {
    latest.current = { doc, diagnostics, onApply, onSave };
  });

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const ed = new CodeEditor();
    ed.create(el, latest.current.doc);
    ed.onApply((t) => latest.current.onApply(t));
    ed.onSave((t) => latest.current.onSave(t));
    ed.setDiagnostics(latest.current.diagnostics);
    editor.current = ed;
    return () => {
      ed.destroy();
      editor.current = null;
    };
  }, []);

  useEffect(() => {
    const ed = editor.current;
    if (ed && ed.getDoc() !== doc) ed.setDoc(doc);
  }, [doc]);

  useEffect(() => {
    editor.current?.setDiagnostics(diagnostics);
  }, [diagnostics]);

  return <div ref={host} className="h-full min-h-0" />;
}
