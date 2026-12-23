/**
 * The editor's UI layout state (U02): which named layout is shown and each layout's docking state.
 * Loaded from main at start (app-wide, `window.api.uiLayout`), saved back (debounced) on every
 * change, and at once on pagehide (V01: reload inside the debounce) and when main asks before it
 * quits (MD1). Command
 * `layout.toggleShowProduction` (F5, commands/keymap.ts) switches the layout; WS01: command
 * `layout.set {name}` (the header's layout tabs, the palette) shows a named one.
 * Without the preload API (plain browser / tests) it runs on the default and saves nothing.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  defaultUiLayoutState,
  isUiLayoutName,
  nextUiLayoutName,
  UI_LAYOUT_NAMES,
  type DockJson,
  type UiLayoutName,
  type UiLayoutState,
} from '../../../shared/ui-layout';
import type { UiLayoutApi } from '../../../shared/preload-api';
import { enumArgSchema, objectArgSchema } from '../commands/args-schema';
import { useCommand } from '../commands/window-commands';
import { createLayoutSaver, flushLayoutSaver, scheduleLayoutSaver } from './layout-saver';

const SAVE_DEBOUNCE_MS = 250;

export function useUiLayout(api: UiLayoutApi | undefined = window.api?.uiLayout) {
  // null until the saved state is read (the dock is built once, from the right layout)
  const [state, setState] = useState<UiLayoutState | null>(() =>
    api ? null : defaultUiLayoutState(),
  );
  // the state the next change starts from: a change is handed to the saver at once, not after the
  // render, so a flush (quit) right after it does not miss it (MD1)
  const latest = useRef(state);

  useEffect(() => {
    if (!api) return;
    let live = true;
    const loaded = (s: UiLayoutState) => {
      if (!live || latest.current) return;
      latest.current = s;
      setState(s);
    };
    api.load().then(loaded, (e: unknown) => {
      console.warn(`[ui-layout] could not load the layout, using the default: ${String(e)}`);
      loaded(defaultUiLayoutState());
    });
    return () => {
      live = false;
    };
  }, [api]);

  // V01: debounced, and flushed on pagehide, unmount and main's quit so the last change stays
  const [saver] = useState(() =>
    createLayoutSaver<UiLayoutState>((s) => {
      api
        ?.save(s)
        .catch((e: unknown) => console.warn(`[ui-layout] could not save the layout: ${String(e)}`));
    }, SAVE_DEBOUNCE_MS),
  );
  useEffect(() => {
    const flush = () => flushLayoutSaver(saver);
    window.addEventListener('pagehide', flush);
    const stop = api?.onFlush(flush);
    return () => {
      stop?.();
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [api, saver]);

  const update = useCallback(
    (f: (s: UiLayoutState) => UiLayoutState) => {
      const cur = latest.current;
      if (!cur) return;
      const next = f(cur);
      if (next === cur) return;
      latest.current = next;
      setState(next);
      if (api) scheduleLayoutSaver(saver, next);
    },
    [api, saver],
  );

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
  useCommand(
    'layout.set',
    'Show layout',
    (args) => {
      const name = (args as { name?: unknown } | undefined)?.name;
      if (isUiLayoutName(name)) setLayout(name);
    },
    undefined,
    { args: { schema: objectArgSchema('name', enumArgSchema(UI_LAYOUT_NAMES)) } },
  );

  return { state, toggle, onDockChange, setLayout };
}
