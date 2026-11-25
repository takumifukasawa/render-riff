import type { RecordingInfo } from '../../../shared/capture';

/** `m:ss` (or `m:ss.t` when `tenths`). */
export function formatElapsed(ms: number, tenths = false): string {
  const total = Math.max(0, ms) / 1000;
  const m = Math.floor(total / 60);
  const s = Math.floor(total % 60);
  const base = `${m}:${String(s).padStart(2, '0')}`;
  return tenths ? `${base}.${Math.floor((total * 10) % 10)}` : base;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** One line for the clip picker: `01:02:03 · 0:05 · 150 fr · 12.3 MB`. */
export function clipLabel(c: RecordingInfo): string {
  const t = new Date(c.modifiedAt);
  const hms = [t.getHours(), t.getMinutes(), t.getSeconds()]
    .map((x) => String(x).padStart(2, '0'))
    .join(':');
  const rec = c.recovered ? ' · recovered' : '';
  return `${hms} · ${formatElapsed(c.durationMs)} · ${c.frames} fr · ${formatBytes(c.bytes)}${rec}`;
}
