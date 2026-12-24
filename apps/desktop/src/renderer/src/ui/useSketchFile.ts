import { useCallback, useEffect, useRef, useState } from 'react';
import type { SketchApi } from '../../../shared/preload-api';
import type { FunctionSessions } from '../editor/functions/sessions';
import {
  adoptedFunctionSessions,
  loadedFunctionSessions,
  baselineIsFunctionSessions,
  clearGoneFunctionSessions,
  editedFunctionSessions,
  goneFunctionSessions,
} from '../editor/functions/sessions';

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
  /**
   * Show `text` as an unsaved edit over the current disk text (T411: the code the output side
   * runs, e.g. restored from last-good). No-op before the first load.
   */
  showDraft: (text: string) => void;
}

const NOTICE_MS = 3000;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface SketchFileOptions {
  /** File inside the sketch directory (default `acceleration.glsl`). */
  file?: string;
  /** First-load text for a file that does not exist yet (not used for the default file). */
  fallback?: string;
  /**
   * Per-function editor state (T309). With `fnId`, unsaved edits are parked in `sessions` when
   * another function is shown and restored when this one is loaded again.
   */
  sessions?: FunctionSessions;
  fnId?: string;
  /** The file was read (`load`) or written (`save`) with `text` (`id` = `fnId`). */
  onFile?: (event: 'load' | 'save', id: string, text: string) => void;
}

const DEFAULT_FILE = 'acceleration.glsl';

/**
 * Sketch file session: load (with retry), save feedback, and external-change handling.
 * Dirty = editor text differs from the last text loaded from / saved to disk. A clean editor is
 * reloaded on an external change; a dirty one keeps its text and raises `conflict`.
 *
 * Switching `name` / `file` (the function switcher) loads the other file into the same session;
 * with `opts.sessions` + `opts.fnId` the unsaved text of the file left behind is kept.
 */
export function useSketchFile(
  name: string,
  api: SketchApi | undefined,
  opts: SketchFileOptions = {},
): SketchFile {
  const { file = DEFAULT_FILE, fallback, sessions, fnId } = opts;
  const onFile = useRef(opts.onFile);
  useEffect(() => {
    onFile.current = opts.onFile;
  });
  const key = `${name}/${file}`;
  const [loaded, setLoaded] = useState<LoadedDoc | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [conflict, setConflict] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const baseline = useRef<string | null>(null);
  const editorText = useRef<string | null>(null);
  const pending = useRef<string | null>(null);
  const seq = useRef(0);
  /** `key` whose text the editor currently shows (editor changes of any other file are ignored). */
  const readyKey = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const flash = useCallback((n: Notice) => {
    clearTimeout(timer.current);
    setNotice(n);
    if (n.kind === 'info') timer.current = setTimeout(() => setNotice(null), NOTICE_MS);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);

  /** Put `text` in the editor against `base` (the disk text; differs from `text` for a draft). */
  const present = useCallback(
    (text: string, base: string, conflictDisk: string | null = null) => {
      baseline.current = base;
      editorText.current = text;
      pending.current = conflictDisk;
      readyKey.current = key;
      setConflict(conflictDisk !== null);
      setLoaded({ text, seq: ++seq.current });
    },
    [key],
  );

  /** Show `text` as if just loaded from disk (external reload, test hooks). */
  const show = useCallback(
    (text: string) => {
      if (sessions && fnId) adoptedFunctionSessions(sessions, fnId, text);
      present(text, text);
    },
    [present, sessions, fnId],
  );

  useEffect(() => {
    if (!api) return;
    let live = true;
    readyKey.current = null;
    (file === DEFAULT_FILE ? api.load(name) : api.load(name, file, fallback)).then(
      (t) => {
        if (!live) return;
        const d = sessions && fnId ? loadedFunctionSessions(sessions, fnId, t) : null;
        if (!d || d.kind === 'disk') present(t, t);
        else if (d.kind === 'draft') present(d.text, d.baseline);
        else present(d.text, d.baseline, d.disk);
        if (fnId) onFile.current?.('load', fnId, t);
      },
      (e: unknown) => {
        if (live) setLoadError(errText(e));
      },
    );
    // External edits reload the text only; applying stays an explicit Cmd/Ctrl+Enter.
    const off = api.onExternalChange((c) => {
      if (c.name !== name || (c.file ?? DEFAULT_FILE) !== file) return;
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
  }, [api, name, file, fallback, attempt, show, present, flash, sessions, fnId]);

  const save = useCallback(
    (text: string) => {
      if (!api) {
        flash({ kind: 'error', text: 'Save failed: preload API missing' });
        return;
      }
      // PF01: the file was renamed / trashed in the Project panel: say so once instead of
      // silently writing the old path back; a second Save writes it (an explicit choice)
      const gone = sessions && fnId ? goneFunctionSessions(sessions, fnId) : null;
      if (gone !== null && sessions && fnId) {
        clearGoneFunctionSessions(sessions, fnId);
        flash({
          kind: 'error',
          text: `Not saved: ${gone} in the Project panel. Save again to write ${name}/${file} back.`,
        });
        return;
      }
      (file === DEFAULT_FILE ? api.save(name, text) : api.save(name, text, file)).then(
        () => {
          baseline.current = text;
          if (sessions && fnId) baselineIsFunctionSessions(sessions, fnId, text);
          flash({ kind: 'info', text: 'Saved' });
          if (fnId) onFile.current?.('save', fnId, text);
        },
        (e: unknown) => flash({ kind: 'error', text: `Save failed: ${errText(e)}` }),
      );
    },
    [api, name, file, flash, sessions, fnId],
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
      if (pending.current !== null) {
        baseline.current = pending.current; // editor stays ahead of disk
        if (sessions && fnId) baselineIsFunctionSessions(sessions, fnId, pending.current);
      }
      pending.current = null;
      setConflict(false);
    }, [sessions, fnId]),
    save,
    onEditorChange: useCallback(
      (text: string) => {
        editorText.current = text;
        if (sessions && fnId && readyKey.current === key)
          editedFunctionSessions(sessions, fnId, text);
      },
      [sessions, fnId, key],
    ),
    adopt: show,
    showDraft: useCallback(
      (text: string) => {
        if (baseline.current === null || readyKey.current !== key) return;
        present(text, baseline.current, pending.current);
      },
      [present, key],
    ),
  };
}
