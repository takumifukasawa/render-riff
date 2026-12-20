import { useCallback, useEffect, useRef, useState } from 'react';
import { useCommand } from '../commands/window-commands';
import { nextLayout, type LayoutMode } from '../layout/shortcuts';
import { DEFAULT_LOOK, sanitizeLook, type Look } from '../../../shared/project-look';
import { PRESETS, applyLook } from './presets';

/** Edits are written to project.json this long after the last one (a slider drag is one write). */
export const SAVE_DELAY_MS = 250;

/**
 * Layout mode + the code overlay look, with the command `layout.toggle`
 * (key Cmd/Ctrl+Shift+L in commands/keymap.ts).
 *
 * UI06: the look is the PROJECT's (project.json `settings.look`, Dense when absent; read at mount,
 * a project switch relaunches the app). `editLook` / `startFrom` change it and save it (main
 * writes project.json). UI09: a project uses one look; there are no show cues (Cmd/Ctrl+1..9,
 * the deck buttons and `look.preset` were removed).
 */
export function useLook() {
  const [mode, setMode] = useState<LayoutMode>('overlay');
  const [look, setLook] = useState<Look>({ ...DEFAULT_LOOK });
  const [saveProblem, setSaveProblem] = useState<string | null>(null);
  const latest = useRef(look);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirty = useRef(false);
  const edited = useRef(false); // an edit happened before the stored look arrived

  const flush = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (!dirty.current) return;
    dirty.current = false;
    const api = window.api?.project?.look;
    if (!api) return;
    api
      .set(latest.current)
      .then((r) => setSaveProblem(r.problem))
      .catch((e: unknown) => setSaveProblem(e instanceof Error ? e.message : String(e)));
  }, []);

  const show = useCallback((l: Look) => applyLook(document.documentElement, l), []);

  // read the stored look once; Dense is on screen until it arrives
  useEffect(() => {
    show(latest.current);
    let live = true;
    void window.api?.project?.look
      .get()
      .then((l) => {
        if (!live || edited.current) return;
        const next = sanitizeLook(l);
        latest.current = next;
        setLook(next);
        show(next);
      })
      .catch(() => {});
    return () => {
      live = false;
      flush();
    };
  }, [show, flush]);

  /** Set the project's look (every field), show it, save it soon. */
  const setProjectLook = useCallback(
    (next: Look) => {
      edited.current = true;
      const l = sanitizeLook(next);
      latest.current = l;
      setLook(l);
      show(l);
      dirty.current = true;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(flush, SAVE_DELAY_MS);
    },
    [show, flush],
  );

  const editLook = useCallback(
    (patch: Partial<Look>) => setProjectLook({ ...latest.current, ...patch }),
    [setProjectLook],
  );

  /** Copy a preset's values into the project's look. */
  const startFrom = useCallback(
    (id: string) => {
      const p = PRESETS.find((x) => x.id === id);
      if (p) setProjectLook({ ...p.look });
    },
    [setProjectLook],
  );

  const toggleLayout = useCallback(() => setMode(nextLayout), []);
  useCommand('layout.toggle', 'Toggle layout (overlay / split)', toggleLayout);
  return {
    mode,
    /** The look of the project (what is saved). */
    look,
    editLook,
    startFrom,
    saveProblem,
    toggleLayout,
  };
}
