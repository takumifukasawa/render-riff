// Field line of the bottom-left status panel (T316) for the 3D grid field: dims, ms of the field work (update + depth splat
// as ONE GPU timestamp pair; "cpu" = encode-time fallback) with the per-pass encode times, the
// debug view's ms, fieldUpdate revision / diagnostics.
import { useEffect, useState } from 'react';
import type { AppField } from './field';

interface Row {
  text: string;
}

const ms = (v: number | null) => (v === null ? '-' : v.toFixed(3));

export function fieldHudText(f: AppField): string {
  const s = f.pass.stats();
  const d = f.debug.stats();
  return (
    `field ${s.dims.join('x')} @${s.cell} m · ${s.enabled ? 'on' : 'off'} · ${s.timing} ms ` +
    `${ms(s.ms.field)} (enc upd ${ms(s.ms.updateCpu)} splat ${ms(s.ms.splatCpu)}) · debug(${d.view}) ${ms(d.ms)} · ` +
    `upd r${s.updateRevision ?? '-'}` +
    (s.error ? ` · ${s.error}` : '') +
    (s.diagnostics > 0 ? ` · ${s.diagnostics} err: ${s.firstDiagnostic ?? ''}` : '')
  );
}

/** The field summary, polled at 4 Hz; rendered inside the stage-3 status panel. */
export function FieldHud({ field }: { field: AppField }) {
  const [row, setRow] = useState<Row>(() => ({ text: fieldHudText(field) }));
  useEffect(() => {
    const id = setInterval(() => setRow({ text: fieldHudText(field) }), 250);
    return () => clearInterval(id);
  }, [field]);
  return (
    <div data-testid="field-hud" className="text-neutral-400">
      {row.text}
    </div>
  );
}
