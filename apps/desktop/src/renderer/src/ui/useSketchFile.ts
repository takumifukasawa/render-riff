import { useCallback, useEffect, useRef, useState } from 'react';
import type { SketchApi } from '../../../shared/preload-api';

export interface Notice {
  kind: 'info' | 'error';
  text: string;
}

export interface LoadedDoc {
  text: string;
  /** Bumps on every (re)load so the editor reloads even when the text equals the old doc. */
  seq: number;
}

export interface SketchFile {
  loaded: LoadedDoc | null;
  loadError: string | null;
  /** `window.api.sketch` is absent (preload failed). */
  apiMissing: boolean;
  notice: Notice | null;
  /** The file changed on disk while the editor has unsaved edits. */
  conflict: boolean;
  retry: () => void;
  /** Conflict: take the disk version. */
  reload: () => void;
  /** Conflict: keep the editor text. */
  keepMine: () => void;
  save: (text: string) => void;
  /** Editor text changed (user typing or programmatic). */
  onEditorChange: (text: string) => void;
  /** Replace the document as if it had just been loaded (test hooks). */
  adopt: (text: string) => void;
}

const NOTICE_MS = 3000;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Sketch file session: load (with retry), save feedback, and external-change handling.
 * Dirty = editor text differs from the last text loaded from / saved to disk. A clean editor is
 * reloaded on an external change; a dirty one keeps its text and raises `conflict`.
 */
export function useSketchFile(name: string, api: SketchApi | undefined): SketchFile {
  const [loaded, setLoaded] = useState<LoadedDoc | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [conflict, setConflict] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const baseline = useRef<string | null>(null);
  const editorText = useRef<string | null>(null);
  const pending = useRef<string | null>(null);
  const seq = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const flash = useCallback((n: Notice) => {
    clearTimeout(timer.current);
    setNotice(n);
    if (n.kind === 'info') timer.current = setTimeout(() => setNotice(null), NOTICE_MS);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);

  const show = useCallback((text: string) => {
    baseline.current = text;
    editorText.current = text;
    pending.current = null;
    setConflict(false);
    setLoaded({ text, seq: ++seq.current });
  }, []);

  useEffect(() => {
    if (!api) return;
    let live = true;
    api.load(name).then(
      (t) => {
        if (!live) return;
        show(t);
      },
      (e: unknown) => {
        if (live) setLoadError(errText(e));
      },
    );
    // External edits reload the text only; applying stays an explicit Cmd/Ctrl+Enter.
    const off = api.onExternalChange((c) => {
      if (c.name !== name) return;
      if (c.text === baseline.current) return; // echo of our own save
      const dirty = editorText.current !== baseline.current;
      if (!dirty) {
        show(c.text);
        flash({ kind: 'info', text: 'Reloaded from disk' });
      } else {
        pending.current = c.text;
        setConflict(true);
      }
    });
    return () => {
      live = false;
      off();
    };
  }, [api, name, attempt, show, flash]);

  const save = useCallback(
    (text: string) => {
      if (!api) {
        flash({ kind: 'error', text: 'Save failed: preload API missing' });
        return;
      }
      api.save(name, text).then(
        () => {
          baseline.current = text;
          flash({ kind: 'info', text: 'Saved' });
        },
        (e: unknown) => flash({ kind: 'error', text: `Save failed: ${errText(e)}` }),
      );
    },
    [api, name, flash],
  );

  return {
    loaded,
    loadError,
    apiMissing: !api,
    notice,
    conflict,
    retry: useCallback(() => {
      setLoadError(null);
      setAttempt((n) => n + 1);
    }, []),
    reload: useCallback(() => {
      if (pending.current !== null) show(pending.current);
    }, [show]),
    keepMine: useCallback(() => {
      if (pending.current !== null) baseline.current = pending.current; // editor stays ahead of disk
      pending.current = null;
      setConflict(false);
    }, []),
    save,
    onEditorChange: useCallback((text: string) => {
      editorText.current = text;
    }, []),
    adopt: show,
  };
}
