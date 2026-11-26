// Operator-layer HUD for the VFX lanes: throttle, awake/asleep, alive count, lane GPU ms
// (timestamp-query; "cpu" = fallback encode time), update revision / diagnostics. Polls at 4 Hz.
import { useEffect, useState } from 'react';
import type { VfxLaneStats } from './vfx-layer';

export function VfxHud({ stats }: { stats: () => VfxLaneStats[] }) {
  const [rows, setRows] = useState<VfxLaneStats[]>([]);
  useEffect(() => {
    const id = setInterval(() => setRows(stats()), 250);
    return () => clearInterval(id);
  }, [stats]);
  return (
    <div
      data-layer="operator"
      data-testid="vfx-hud"
      className="pointer-events-none absolute right-2 bottom-2 rounded bg-black/60 px-2 py-1 font-mono text-[11px] text-neutral-200"
    >
      {rows.map((r) => (
        <div key={r.id}>
          {r.id} · thr {r.throttle.toFixed(2)} · {r.sleeping ? 'asleep' : 'awake'} · alive{' '}
          {r.alive ?? '-'}/{r.capacity}
          {r.trails
            ? ` · strips ${r.trails.strips ?? '-'}/${r.trails.stripCapacity} · ev ${r.trails.events ?? '-'}${r.trails.dropped ? ` (-${r.trails.dropped})` : ''}`
            : ''}{' '}
          · {r.timing} {r.ms === null ? '-' : r.ms.toFixed(3)} ms · upd r{r.updateRevision ?? '-'}
          {r.error ? ` · ${r.error}` : ''}
          {r.diagnostics > 0 ? ` · ${r.diagnostics} err: ${r.firstDiagnostic ?? ''}` : ''}
        </div>
      ))}
    </div>
  );
}
