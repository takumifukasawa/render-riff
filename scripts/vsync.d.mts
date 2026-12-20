// Types for scripts/vsync.mjs (imported by the e2e specs).
export const OVER_FACTOR: number;
export const TWO_VSYNC_FACTOR: number;
export function medianOf(xs: number[]): number;
export function classifyVsyncs(
  intervals: number[],
  vsync?: number,
): { vsync: number; over: number[]; twoVsync: number[] };
export type TickInterval = { start: number; end: number; ms: number };
export function intervalsOfTicks(ticks: number[]): TickInterval[];
export function tickAfter(ticks: number[], at: number | null | undefined, n: number): number;
export type ClockSample = { before: number; other: number; after: number };
export function clockOffset(samples: ClockSample[]): { offset: number; err: number };
export type AttributedInterval = {
  start: number;
  end: number;
  ms: number;
  action: number | null;
  fromAction: number | null;
};
export function attributeOverVsyncs(
  intervals: Array<{ start: number; end: number; ms?: number }>,
  actions: Array<[number, number]>,
  vsync: number,
): { failing: AttributedInterval[]; outside: AttributedInterval[] };
