import { defineConfig } from 'vitest/config';

// The package's own test run (`npm test` in this directory); a repository's root run may pick
// the same files up through its packages/*/src glob.
export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: ['src/**/*.test.ts'],
    passWithNoTests: false,
  },
});
