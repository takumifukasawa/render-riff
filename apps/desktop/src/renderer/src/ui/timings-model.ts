// Text of the "GPU timings" HUD section (R404): frame span + one line per pass. Pure (tested).
import type { HostTimings } from '../host/render-host';

const ms = (v: number | null): string => (v === null ? '-' : v.toFixed(2));

export function timingsHeadline(t: HostTimings | undefined): string {
  if (!t) return 'no timings yet';
  const span = `frame span ${ms(t.frameSpanMs)} ms`;
  return t.source === 'gpu' ? span : `${span} (no timestamp-query: CPU encode times only)`;
}

/** `<view>/<pass>  gpu 0.12 ms  cpu 0.03 ms`, slowest GPU pass first (CPU when no GPU data). */
export function timingsLines(t: HostTimings | undefined): string[] {
  if (!t) return [];
  const key = (p: HostTimings['passes'][number]) => p.gpuMs ?? p.cpuMs ?? -1;
  return [...t.passes]
    .sort((a, b) => key(b) - key(a) || (a.name < b.name ? -1 : 1))
    .map((p) => `${p.name}  gpu ${ms(p.gpuMs)} ms  cpu ${ms(p.cpuMs)} ms`);
}
