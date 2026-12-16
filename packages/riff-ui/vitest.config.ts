import { defineConfig } from 'vitest/config';

// The package's own test run (`npm test -w @render-riff/riff-ui`); the repository's root run picks
// the same files up through its packages/*/src glob.
export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: ['src/**/*.test.ts'],
    passWithNoTests: false,
  },
});
