/**
 * EDITOR window (SB06, decision 0022 E): the answer of `scripts.status`, from main's trust / gate
 * (`scripts:status`), the output's last `scripts.state` and the run's exceptions.
 *
 * Plain data + functions.
 */
import type { ScriptsStatusResult } from '../../../shared/api/methods-scripts';
import type { ScriptsMainStatus } from '../../../shared/script-tools';
import type { ScriptsStateEvent } from '../host/protocol';
import type { ScriptErrors } from './script-errors';

/** Main unreachable (no preload): the project is treated as having no scripts. */
export const NO_MAIN_STATUS: ScriptsMainStatus = {
  hasScripts: false,
  trust: 'unasked',
  gate: { stopped: false, reason: null, until: null },
};

export function scriptsStatusOf(
  main: ScriptsMainStatus,
  state: ScriptsStateEvent | null,
  errors: Pick<ScriptErrors, 'list'>,
): ScriptsStatusResult {
  return {
    hasScripts: main.hasScripts,
    trust: main.trust,
    gate: { ...main.gate },
    generation: state?.generation ?? 0,
    loading: state?.loading ?? false,
    changed: state?.changed ?? false,
    components: (state?.components ?? []).map((c) => ({ id: c.id, file: c.file })),
    diagnostics: { load: state?.diagnostics.length ?? 0, runtime: errors.list.length },
  };
}
