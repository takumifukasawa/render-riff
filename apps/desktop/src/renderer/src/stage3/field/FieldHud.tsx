// Field line of the bottom-left status panel (T316) for the 3D grid field: dims, ms of the field
// work (update + depth splat as ONE GPU timestamp pair; "cpu" = encode-time fallback) with the
// per-pass encode times, the debug view's ms, fieldUpdate revision / diagnostics. Data from the
// engine's 4 Hz `hud.tick` (T403).
import type { Stage3Hud } from '../../host/protocol';

type FieldHudData = NonNullable<Stage3Hud['field']>;

const ms = (v: number | null) => (v === null ? '-' : v.toFixed(3));

export function fieldHudText({ pass: s, debug: d }: FieldHudData): string {
  return (
    `field ${s.dims.join('x')} @${s.cell} m · ${s.enabled ? 'on' : 'off'} · ${s.timing} ms ` +
    `${ms(s.ms.field)} (enc upd ${ms(s.ms.updateCpu)} splat ${ms(s.ms.splatCpu)}) · debug(${d.view}) ${ms(d.ms)} · ` +
    `upd r${s.updateRevision ?? '-'}` +
    (s.error ? ` · ${s.error}` : '') +
    (s.diagnostics > 0 ? ` · ${s.diagnostics} err: ${s.firstDiagnostic ?? ''}` : '')
  );
}

/** The field summary, rendered inside the stage-3 status panel. */
export function FieldHud({ field }: { field: FieldHudData }) {
  return (
    <div data-testid="field-hud" className="text-vj-panel-fg-muted">
      {fieldHudText(field)}
    </div>
  );
}
