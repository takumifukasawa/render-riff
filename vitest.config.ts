import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';

// Robust under machine load (parallel worktrees, load average 15-30): the worker start timeout
// inside vitest is a fixed constant (not configurable), so starting fewer workers at once is the
// lever; the generous per-test timeout covers file-scanning tests that crawl when the disk and
// CPU are contended. Neither weakens an assertion. RENDER_RIFF_VITEST_WORKERS overrides.
const workers =
  Number(process.env.RENDER_RIFF_VITEST_WORKERS) ||
  Math.max(2, Math.min(2, Math.floor(availableParallelism() / 2)));

export default defineConfig({
  test: {
    include: [
      'apps/*/src/**/*.test.{ts,tsx}',
      'packages/*/src/**/*.test.{ts,tsx}',
      'tools/*/src/**/*.test.{ts,tsx}',
      'packages/*/examples/**/*.test.{ts,tsx}',
      'scripts/*.test.mjs',
    ],
    passWithNoTests: false,
    maxWorkers: workers,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
