/**
 * F5-R1 (review spec-1, plan Q3 (a) "iPhone と Mac から呼び出す"): the Mac recalls a preset of
 * `remote.json` (the Remote panel's Presets section, the `remote.preset` API method). Same rules as
 * the phone's `preset.recall` (remote/exec.ts): only params of enabled, writable layout controls,
 * values coerced to their declaration; the rest is reported, not written. The Mac writes with the
 * `'live'` source (like the HUD and `params.set`): a held param takes it into its base and a
 * `liveOverride` track keeps playing. S1c (0021 G): `fromApi` leaves the live-output params out (named
 * in the warnings); a preset with nothing else to write is refused. Plain data + functions.
 */
import { resolveParam, type ParamRegistry } from '@render-riff/params';
import { API_REFUSED_OUTPUT } from '../../../shared/api/methods-commands';
import type { RemoteLayout } from '../../../shared/remote/layout';
import { isOutputParam } from '../api/output-params';
import { createRemoteExec, planRemotePreset, runRemotePlan } from './exec';
import { buildRemoteSurface, type RemoteResolve } from './surface';

import type { RemotePresetReply } from '../host/protocol';

export type { RemotePresetReply };

/** Who recalls: the external API may not write the live-output params (0021 G). */
export type RecallOptions = { fromApi?: boolean };

/** `refusedOutput`: nothing was written, the preset holds only params the API may not write. */
export type RecallReply = RemotePresetReply & { refusedOutput?: boolean; warnings?: string[] };

export type RecallPreset = (name: string, opts?: RecallOptions) => Promise<RecallReply>;

/** The lookup the remote uses: the first registry that has the id. */
export function resolveInRegistries(regs: readonly ParamRegistry[]): RemoteResolve {
  return (id) => {
    for (const r of regs) {
      const hit = resolveParam(r, id);
      if (hit) return hit;
    }
    return null;
  };
}

export function recallRemotePreset(
  layout: RemoteLayout,
  resolve: RemoteResolve,
  name: string,
  opts: RecallOptions = {},
): RecallReply {
  if (!layout.presets.some((p) => p.name === name)) {
    const names = layout.presets.map((p) => p.name).join(', ') || 'none';
    return { ok: false, message: `no preset "${name}" in remote.json (presets: ${names})` };
  }
  const x = createRemoteExec(layout, buildRemoteSurface(layout, resolve, 0));
  const refused: string[] = [];
  const plan = planRemotePreset(x, name, (t) => {
    if (!opts.fromApi || !isOutputParam(t)) return true;
    refused.push(`[remote] preset "${name}": ${t.id}: ${API_REFUSED_OUTPUT}`);
    return false;
  });
  const warnings = [...plan.warnings, ...refused];
  if (refused.length > 0 && plan.steps.every((s) => s.kind === 'preset' && s.values.length === 0))
    return {
      ok: false,
      message: `preset "${name}": ${API_REFUSED_OUTPUT}`,
      refusedOutput: true,
      warnings,
    };
  runRemotePlan(
    plan,
    { poll: () => {}, timeline: () => {}, warn: (l) => warnings.push(l) },
    'live',
  );
  const written = plan.steps.flatMap((s) =>
    s.kind === 'preset' ? s.values.map((v) => v.target.id) : [],
  );
  return { ok: true, name, written, warnings };
}
