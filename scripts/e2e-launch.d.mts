// Types for scripts/e2e-launch.mjs (imported by apps/desktop/e2e/*.ts).
export function e2eLaunchArgs(userData: string): string[];
export function e2eLaunchEnv(
  appDir: string,
  env?: Record<string, string | undefined>,
): Record<string, string>;
