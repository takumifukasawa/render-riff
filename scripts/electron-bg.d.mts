// Types for scripts/electron-bg.mjs (imported by apps/desktop/e2e/fixtures.ts).
export interface ElectronBgOptions {
  quiet?: boolean;
}
export function cacheDir(): string;
export function ensureElectronBg(opts?: ElectronBgOptions): string | null;
export function electronBgExecutable(opts?: ElectronBgOptions): string | null;
export function electronBgEnv(opts?: ElectronBgOptions): Record<string, string>;
export function isBackgroundMode(env: Record<string, string | undefined>): boolean;
