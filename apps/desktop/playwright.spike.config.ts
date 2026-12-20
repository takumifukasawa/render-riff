import { defineConfig } from '@playwright/test';
import base from './playwright.config';

// Measurement spikes (`*.spike.ts`): never part of the harness e2e check.
// `npm run build:e2e && RENDER_RIFF_BACKGROUND=1 npx playwright test -c playwright.spike.config.ts`
export default defineConfig({ ...base, testMatch: '**/*.spike.ts', timeout: 300_000 });
