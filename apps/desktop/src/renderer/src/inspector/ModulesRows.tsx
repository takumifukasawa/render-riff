/**
 * SC04 (decision 0022 D) / F5-6: the Inspector "Modules" section: every module the scripts can
 * import, one line each: a switch, its name, what it is (built-in, plugin, project; always on),
 * whether it is enabled and why not, and the modules it needs. A plugin's switch writes project.json
 * `settings.modules` through main (`window.api.project.modules.set`: under the project file lock,
 * then main's module gate, so its panel, header chip and services follow at once). The scripts see
 * it at the next Play; while playing, a row whose switch differs from what the running scripts
 * loaded says "Restart to apply". Built-in and project modules have a disabled switch with the
 * reason. Not an undo step (a file setting, like the Window settings).
 *
 * The rows are main's list (project.json now) when there is one, plus the modules only the
 * scripts' last load knows (the project module); without main, the last load's list.
 */
import { useCallback, useEffect, useState } from 'react';
import type { ModuleInfo } from '@render-riff/scene';
import type { ProjectApi } from '../../../shared/preload-api';
import { useEngineEvent } from '../host/engine-client';
import { usePlayState } from '../play/play-commands';
import { isPlaying } from '../play/play-mode';
import { Note, Toggle } from './controls';

/** The line of one module (plain text). */
export function moduleLine(m: ModuleInfo): string {
  const kind = m.alwaysOn ? `${m.kind}, always on` : m.kind;
  const state = m.state === 'enabled' ? 'enabled' : `disabled: ${m.reason ?? m.state}`;
  const needs = m.dependencies.length > 0 ? `, needs ${m.dependencies.join(', ')}` : '';
  return `${m.name} (${kind}): ${state}${needs}`;
}

export type ModuleRow = {
  info: ModuleInfo;
  /** The module's own switch (a plugin whose dependency is off is still switched on). */
  on: boolean;
  /** Why the switch cannot be used (null: a plugin). */
  locked: string | null;
  /** Playing, and the running scripts loaded it in the other state. */
  restart: boolean;
};

const lockedReason = (m: ModuleInfo): string | null =>
  m.kind === 'plugin'
    ? null
    : m.kind === 'project'
      ? "The project's own scripts: always on"
      : `${m.name} ships with the app and is always on`;

const enabledIn = (m: ModuleInfo) => m.state === 'enabled';

/**
 * The rows: `configured` (main: project.json now) when known, plus the modules only `applied` (the
 * scripts' last load) lists; else `applied`. Restart marks where they disagree while playing.
 */
export function moduleRowsOf(
  applied: readonly ModuleInfo[] | undefined,
  configured: readonly ModuleInfo[] | null,
  playing: boolean,
): ModuleRow[] {
  const loaded = applied ?? [];
  const base = configured
    ? [...configured, ...loaded.filter((a) => !configured.some((c) => c.name === a.name))]
    : loaded;
  return base.map((info) => {
    const was = configured ? loaded.find((a) => a.name === info.name) : undefined;
    return {
      info,
      on: info.state !== 'disabled',
      locked: lockedReason(info),
      restart: playing && was !== undefined && enabledIn(was) !== enabledIn(info),
    };
  });
}

type ModulesApi = ProjectApi['modules'];

const modulesApi = (): ModulesApi | null => window.api?.project?.modules ?? null;

/** main's list (null until it answers, or without main), re-read when the inactive set changes. */
function useConfiguredModules(): {
  list: ModuleInfo[] | null;
  problem: string | null;
  set: (name: string, enabled: boolean) => void;
} {
  const [list, setList] = useState<ModuleInfo[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    const api = modulesApi();
    if (!api) return;
    let live = true;
    const load = () =>
      void api.list().then(
        (l) => live && setList(l),
        () => {}, // main could not say: the scripts' list stays
      );
    load();
    const off = api.onInactiveChanged(load);
    return () => {
      live = false;
      off();
    };
  }, []);
  const set = useCallback((name: string, enabled: boolean) => {
    const api = modulesApi();
    if (!api) return;
    void api.set(name, enabled).then(
      (a) => {
        setList(a.modules);
        setProblem(a.problem);
      },
      (e: unknown) => setProblem(e instanceof Error ? e.message : String(e)),
    );
  }, []);
  return { list, problem, set };
}

export function ModulesList() {
  const state = useEngineEvent('scripts.state');
  // while playing, Restart is what applies a switch (stopped: the next Play does)
  const playing = isPlaying(usePlayState());
  const configured = useConfiguredModules();
  const rows = moduleRowsOf(state?.modules, configured.list, playing);
  if (rows.length === 0) {
    // RC02 CC4: a load that failed before any list existed is an error, not "not loaded yet"
    const failed = (state?.diagnostics.length ?? 0) > 0;
    return (
      <span
        className="rr-readout rr-readout-muted"
        data-testid="modules-empty"
        data-state={failed ? 'error' : 'empty'}
      >
        {failed ? 'could not load the project scripts (see Diagnostics)' : 'not loaded yet'}
      </span>
    );
  }
  return (
    <div className="rr-stack">
      <ul className="rr-readout" data-testid="modules-list">
        {rows.map((r) => (
          <li
            key={r.info.name}
            data-testid={`module-${r.info.name}`}
            data-state={r.info.state}
            className={r.info.state === 'enabled' ? undefined : 'rr-readout-muted'}
          >
            <span className="rr-row">
              <Toggle
                on={r.on}
                disabled={r.locked !== null || configured.list === null}
                testId={`module-switch-${r.info.name}`}
                title={
                  r.locked ??
                  `${r.info.name}: ${r.on ? 'on' : 'off'} (saved in project.json; the scripts see it at the next Play or Restart)`
                }
                onClick={() => configured.set(r.info.name, !r.on)}
              />
              <span className="rr-truncate">{moduleLine(r.info)}</span>
              {r.restart && (
                <span className="rr-readout-muted" data-testid={`module-restart-${r.info.name}`}>
                  Restart to apply
                </span>
              )}
            </span>
          </li>
        ))}
      </ul>
      {configured.problem && (
        <Note tone="error" testId="modules-save-problem">
          project.json was not saved: {configured.problem}
        </Note>
      )}
    </div>
  );
}
