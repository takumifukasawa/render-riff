/**
 * The editor's UI layout state (U02): which named layout is shown and each layout's docking state.
 * Loaded from main at start (app-wide, `window.api.uiLayout`), saved back (debounced) on every
 * change. Command `layout.toggleShowProduction` (F5, commands/keymap.ts) switches the layout.
 * Without the preload API (plain browser / tests) it runs on the default and saves nothing.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  defaultUiLayoutState,
  nextUiLayoutName,
  type DockJson,
  type UiLayoutName,
  type UiLayoutState,
} from '../../../shared/ui-layout';
import type { UiLayoutApi } from '../../../shared/preload-api';
import { useCommand } from '../commands/window-commands';

const SAVE_DEBOUNCE_MS = 250;

export function useUiLayout(api: UiLayoutApi | undefined = window.api?.uiLayout) {
  // null until the saved state is read (the dock is built once, from the right layout)
  const [state, setState] = useState<UiLayoutState | null>(() =>
    api ? null : defaultUiLayoutState(),
  );
  const dirty = useRef(false);

  useEffect(() => {
    if (!api) return;
    let live = true;
    api.load().then(
      (s) => live && setState((cur) => cur ?? s),
      (e: unknown) => {
        console.warn(`[ui-layout] could not load the layout, using the default: ${String(e)}`);
        if (live) setState((cur) => cur ?? defaultUiLayoutState());
      },
    );
    return () => {
      live = false;
    };
  }, [api]);

  useEffect(() => {
    if (!api || !state || !dirty.current) return;
    const t = setTimeout(() => {
      dirty.current = false;
      api
        .save(state)
        .catch((e: unknown) => console.warn(`[ui-layout] could not save the layout: ${String(e)}`));
    }, SAVE_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [api, state]);

  const update = useCallback((f: (s: UiLayoutState) => UiLayoutState) => {
    setState((s) => {
      if (!s) return s;
      dirty.current = true;
      return f(s);
    });
  }, []);

  const toggle = useCallback(
    () => update((s) => ({ ...s, active: nextUiLayoutName(s.active) })),
    [update],
  );
  const onDockChange = useCallback(
    (layout: UiLayoutName, dock: DockJson, closed: string[]) =>
      update((s) => ({
        ...s,
        docks: { ...s.docks, [layout]: dock },
        closed: { ...s.closed, [layout]: closed },
      })),
    [update],
  );
  /** U07: switch to `layout` (command `panel.show` for a panel of the other layout). */
  const setLayout = useCallback(
    (layout: UiLayoutName) => update((s) => (s.active === layout ? s : { ...s, active: layout })),
    [update],
  );
  useCommand('layout.toggleShowProduction', 'Switch layout (Show / Production)', toggle);

  return { state, toggle, onDockChange, setLayout };
}
