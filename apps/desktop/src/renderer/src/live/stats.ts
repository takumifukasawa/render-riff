// Small statistics helpers for apply-latency metrics.
//
// median: middle value of the sorted samples; mean of the two middle values for an even count.
// p95:    nearest-rank method — the ceil(0.95 * n)-th smallest sample (no interpolation), so
//         the reported value is always one that was actually observed. With few samples
//         (n < 20) p95 is simply the maximum; read it as "worst case seen" there.

export interface Summary {
  count: number;
  median: number | null;
  p95: number | null;
}

export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(sorted.length, Math.max(1, Math.ceil(p * sorted.length)));
  return sorted[rank - 1]!;
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function summarize(values: readonly number[]): Summary {
  return { count: values.length, median: median(values), p95: percentile(values, 0.95) };
}
