// Timing (T) tests (TS10, docs/decisions/0040-timing-tests-by-scope.md): frame budgets, vsync
// intervals, latency p95. They fail under machine load, so a task check runs them only when the task
// touches the per-frame path (apps/desktop/e2e/areas.json `perf` / `perfPaths`, or test_scope.perf);
// `harness check --full` runs them as a second phase through scripts/perf-check.sh (a failed test is
// run again once alone).
//
// Tags go at the end of the test title (Playwright reads @words in a title as tags; a title suffix
// keeps the diff to one line, where a `{ tag }` argument re-indents the whole body under Prettier):
// - `@perf`: the whole test is a timing test: `test('A7: ... @perf', async ...)`. Dropped from a task
//   check without perf (`--grep-invert @perf`).
// - `@timing`: a functional test with a timing block (sampling + assert). The functional part always
//   runs; the block runs only when timingOn(). perf-check.sh and the second phase of --full pick it up.
//
// run-check.sh sets RENDER_RIFF_E2E_TIMING=0 when the T tests are dropped; Playwright passes the
// environment to its workers. A plain `npx playwright test` keeps every timing block on.
/** Whether a @timing test runs its timing block (sampling and the budget assert). */
export const timingOn = (): boolean => process.env.RENDER_RIFF_E2E_TIMING !== '0';
