/**
 * Decision 0042 §5: the editor window's copy of which modules are off (main reads project.json
 * `settings.modules`; `window.api.project.modules`). Plugin panels (`PANEL_MODULES`) and header
 * chips follow it. Until main answers, `known` is false: the dock waits for it and `moduleOn` says
 * off, so a disabled plugin's panel or chip never flashes in at start. Plain data + functions.
 */
import { useSyncExternalStore } from 'react';
import { PANELS, panelAvailable } from '../../../shared/panels';
import type { ProjectApi } from '../../../shared/preload-api';

export type InactiveModules = { known: boolean; inactive: readonly string[] };

type ModulesApi = Pick<ProjectApi['modules'], 'inactive' | 'onInactiveChanged'>;

export type InactiveModulesStore = {
  api: ModulesApi | null;
  snapshot: InactiveModules;
  listeners: Set<() => void>;
  started: boolean;
};

const UNKNOWN: InactiveModules = { known: false, inactive: [] };

export function createInactiveModulesStore(api: ModulesApi | null): InactiveModulesStore {
  // no main (design reference page, unit tests): every plugin is on
  return {
    api,
    snapshot: api ? UNKNOWN : { known: true, inactive: [] },
    listeners: new Set(),
    started: false,
  };
}

function put(s: InactiveModulesStore, inactive: readonly string[]): void {
  s.snapshot = { known: true, inactive: [...inactive] };
  for (const cb of [...s.listeners]) cb();
}

/** Subscribes to main on first use; the first answer and every later change land in `snapshot`. */
export function startInactiveModulesStore(s: InactiveModulesStore): void {
  if (s.started || !s.api) return;
  s.started = true;
  s.api.onInactiveChanged((list) => put(s, list));
  void s.api.inactive().then(
    (list) => put(s, list),
    // main could not say: every plugin on (the scripts report a broken project.json themselves)
    () => put(s, []),
  );
}

export function subscribeInactiveModules(s: InactiveModulesStore, cb: () => void): () => void {
  startInactiveModulesStore(s);
  s.listeners.add(cb);
  return () => void s.listeners.delete(cb);
}

/** Whether module `name` is on: false until main has answered (see the file comment). */
export const moduleOn = (m: InactiveModules, name: string): boolean =>
  m.known && !m.inactive.includes(name);

/** The panel ids to keep out of the dock: those of the modules that are off. */
export function hiddenPanelsOf(m: InactiveModules): string[] {
  return PANELS.map((p) => p.id).filter((id) => !panelAvailable(id, m.inactive));
}

let store: InactiveModulesStore | null = null;
const windowStore = (): InactiveModulesStore =>
  (store ??= createInactiveModulesStore(window.api?.project?.modules ?? null));

export function useInactiveModules(): InactiveModules {
  const s = windowStore();
  return useSyncExternalStore(
    (cb) => subscribeInactiveModules(s, cb),
    () => s.snapshot,
  );
}
