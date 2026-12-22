/**
 * F5-R1 (review spec-1, plan Q3 (a) "iPhone と Mac から呼び出す"): the Mac recalls a preset of
 * `remote.json` (the Remote panel's Presets section, the `remote.preset` API method). Same rules as
 * the phone's `preset.recall` (remote/exec.ts): only params of enabled, writable layout controls,
 * values coerced to their declaration; the rest is reported, not written. The Mac writes with the
 * `'live'` source (like the HUD and `params.set`): a held param takes it into its base and a
 * `liveOverride` track keeps playing. Plain data + functions.
 */
import { resolveParam, type ParamRegistry } from '@render-riff/params';
import type { RemoteLayout } from '../../../shared/remote/layout';
import { createRemoteExec, planRemotePreset, runRemotePlan } from './exec';
import { buildRemoteSurface, type RemoteResolve } from './surface';

export type RemotePresetReply =
  | { ok: true; name: string; written: string[]; warnings: string[] }
  | { ok: false; message: string };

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
): RemotePresetReply {
  if (!layout.presets.some((p) => p.name === name)) {
    const names = layout.presets.map((p) => p.name).join(', ') || 'none';
    return { ok: false, message: `no preset "${name}" in remote.json (presets: ${names})` };
  }
  const x = createRemoteExec(layout, buildRemoteSurface(layout, resolve, 0));
  const plan = planRemotePreset(x, name);
  const warnings = [...plan.warnings];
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
