/**
 * SC04 (decision 0022 D): the Inspector "Modules" section: every module the scripts can import,
 * read-only (the toggle UI is F5; until then project.json `settings.modules` decides, applied at
 * the next Play / Restart / script load). One line per module: its name, what it is (built-in,
 * plugin, project; always on), whether it is enabled and why not, and the modules it needs.
 */
import type { ModuleInfo } from '@render-riff/scene';
import { useEngineEvent } from '../host/engine-client';
import { Tooltip } from '../kit';

/** The line of one module (plain text: the list is read-only). */
export function moduleLine(m: ModuleInfo): string {
  const kind = m.alwaysOn ? `${m.kind}, always on` : m.kind;
  const state = m.state === 'enabled' ? 'enabled' : `disabled: ${m.reason ?? m.state}`;
  const needs = m.dependencies.length > 0 ? `, needs ${m.dependencies.join(', ')}` : '';
  return `${m.name} (${kind}): ${state}${needs}`;
}

export function ModulesList() {
  const state = useEngineEvent('scripts.state');
  const modules = state?.modules ?? [];
  if (modules.length === 0) {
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
    <Tooltip text='Read-only. Switch a plugin off in project.json: "settings": { "modules": { "render-riff/midi": { "enabled": false } } } (applies at the next Play / Restart; the list shows project.json as of the last load)'>
      <ul className="rr-readout" data-testid="modules-list">
        {modules.map((m) => (
          <li
            key={m.name}
            data-testid={`module-${m.name}`}
            data-state={m.state}
            className={m.state === 'enabled' ? undefined : 'rr-readout-muted'}
          >
            {moduleLine(m)}
          </li>
        ))}
      </ul>
    </Tooltip>
  );
}
