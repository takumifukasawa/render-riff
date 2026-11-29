import { defineConfig } from '@playwright/test';

// E2E for the stage-1 acceptance items (docs/spec/lidar-livecoding.md). Runs the BUILT app
// (out-e2e/, built with VITE_RENDER_RIFF_TEST_HOOKS=1) under Electron with real WebGPU.
// Build + run: `npm run test:e2e -w @render-riff/desktop` (needs a Mac with WebGPU).
export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  reporter: [['list']],
  outputDir: './e2e/.results',
});
