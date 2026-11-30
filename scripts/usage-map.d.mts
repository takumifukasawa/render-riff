// Types for scripts/usage-map.mjs (imported by apps/desktop/electron.vite.config.ts).
export type UsagePanel = {
  id: string;
  files: number;
  parts: Record<string, number>;
  classes: Record<string, number>;
  own: { file: string; kind: string; line: number }[];
  style: { inline: number; utilities: number };
};
export type UsageMap = { parts: string[]; panels: UsagePanel[] };
export const SRC_DIR: string;
export function kitExports(indexText: string): string[];
export function scanFile(
  file: string,
  text: string,
  exports: string[],
): {
  parts: Record<string, number>;
  classes: Record<string, number>;
  own: { kind: string; line: number }[];
  style: { inline: number; utilities: number };
};
export function buildUsageMap(root: string): UsageMap;
