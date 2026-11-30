import { useCallback, useEffect, useRef, useState } from 'react';
import { useCommand } from '../commands/window-commands';
import { nextLayout, type LayoutMode } from '../layout/shortcuts';
import { DEFAULT_LOOK, sanitizeLook, type Look } from '../../../shared/project-look';
import { PRESETS, applyLook, applyPreset } from './presets';

/** The cue id that means "no cue: the project's own look". */
export const PROJECT_LOOK = 'project';

/** Edits are written to project.json this long after the last one (a slider drag is one write). */
export const SAVE_DELAY_MS = 250;

/** `{ index }` (the keys Cmd/Ctrl+1..9, the deck) or `{ id }` (the inspector picker, V02). */
const cueAt = (args: unknown) => {
  const a = args as { index?: unknown; id?: unknown } | undefined;
  if (typeof a?.index === 'number') return PRESETS[a.index];
  return typeof a?.id === 'string' ? PRESETS.find((p) => p.id === a.id) : undefined;
};
const isProjectArg = (args: unknown) => (args as { id?: unknown } | undefined)?.id === PROJECT_LOOK;

/**
 * Layout mode + the code overlay look, with their commands `layout.toggle` and `look.preset`
 * (`{ index }` or `{ id }`; keys Cmd/Ctrl+Shift+L and Cmd/Ctrl+1..9 in commands/keymap.ts).
 *
 * UI06: the look is the PROJECT's (project.json `settings.look`, Dense when absent; read at mount,
 * a project switch relaunches the app). `editLook` / `startFrom` change it and save it (main
 * writes project.json). A preset command is a SHOW CUE: it shows that preset on top of the
 * project's look for this session only, nothing is written; `look.preset project` (or any edit of
 * the project's look) drops the cue. Why a cue does not overwrite the project's look: the keys
 * are played live during a show; a stray key press must not rewrite the project's saved values.
 */
export function useLook() {
  const [mode, setMode] = useState<LayoutMode>('overlay');
  const [look, setLook] = useState<Look>({ ...DEFAULT_LOOK });
  const [cue, setCue] = useState<string>(PROJECT_LOOK);
  const [saveProblem, setSaveProblem] = useState<string | null>(null);
  const latest = useRef(look);
  const cueRef = useRef(cue);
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

  const show = useCallback((l: Look, c: string) => {
    const p = PRESETS.find((x) => x.id === c);
    if (p) applyPreset(document.documentElement, p);
    else applyLook(document.documentElement, l);
  }, []);

  // read the stored look once; Dense is on screen until it arrives
  useEffect(() => {
    show(latest.current, cueRef.current);
    let live = true;
    void window.api?.project?.look
      .get()
      .then((l) => {
        if (!live || edited.current) return;
        const next = sanitizeLook(l);
        latest.current = next;
        setLook(next);
        show(next, cueRef.current);
      })
      .catch(() => {});
    return () => {
      live = false;
      flush();
    };
  }, [show, flush]);

  const chooseCue = useCallback(
    (id: string) => {
      if (id !== PROJECT_LOOK && !PRESETS.some((p) => p.id === id)) return;
      cueRef.current = id;
      setCue(id);
      show(latest.current, id);
    },
    [show],
  );

  /** Set the project's look (every field), show it, save it soon. Drops a show cue. */
  const setProjectLook = useCallback(
    (next: Look) => {
      edited.current = true;
      const l = sanitizeLook(next);
      latest.current = l;
      setLook(l);
      cueRef.current = PROJECT_LOOK;
      setCue(PROJECT_LOOK);
      show(l, PROJECT_LOOK);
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
  useCommand(
    'look.preset',
    'Editor look',
    (args) => {
      if (isProjectArg(args)) return chooseCue(PROJECT_LOOK);
      const p = cueAt(args);
      if (p) chooseCue(p.id);
    },
    (args) => isProjectArg(args) || cueAt(args) !== undefined,
    // K401: `look.preset <id>` in the command palette
    {
      arg: {
        values: [PROJECT_LOOK, ...PRESETS.map((p) => p.id)],
        toArgs: (id) => ({ id }),
        required: true,
      },
    },
  );
  return {
    mode,
    /** The look of the project (what is saved). */
    look,
    /** The show cue on top of it, or `PROJECT_LOOK`. */
    presetId: cue,
    choose: chooseCue,
    editLook,
    startFrom,
    saveProblem,
    toggleLayout,
  };
}
