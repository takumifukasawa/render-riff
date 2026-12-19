import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { RESULTS_DIR, parseReportArgs, reportTargets, specSeconds } from './e2e-report.mjs';
import { formatScopeDiff, outsideScope } from './agent/scope-diff.mjs';

describe('e2e-report', () => {
  it('keeps reports outside Playwright outputDir (emptied at the start of every run)', () => {
    const config = readFileSync(
      fileURLToPath(import.meta.resolve('../apps/desktop/playwright.config.ts')),
      'utf8',
    );
    const outputDir = /outputDir:\s*'\.\/([^']+)'/.exec(config)?.[1];
    expect(outputDir).toBeTruthy();
    const kept = `${RESULTS_DIR}/`;
    expect(kept.startsWith(`apps/desktop/${outputDir}/`)).toBe(false);
    const runCheck = readFileSync(
      fileURLToPath(import.meta.resolve('../apps/desktop/e2e/run-check.sh')),
      'utf8',
    );
    expect(runCheck).toContain(
      `cp "$report" ${RESULTS_DIR.replace('apps/desktop/', '')}/last-full-report.json`,
    );
  });
  it('a subset run never targets the full-run report', () => {
    expect(reportTargets(false)).toEqual(['last-report.json']);
    expect(reportTargets(true)).toEqual(['last-report.json', 'last-full-report.json']);
  });
  it('sums test durations per spec file, slowest first', () => {
    const report = {
      suites: [
        {
          file: 'a.spec.ts',
          suites: [{ specs: [{ tests: [{ results: [{ duration: 1000 }, { duration: 500 }] }] }] }],
        },
        {
          file: 'b.spec.ts',
          specs: [{ tests: [{ results: [{ duration: 4000 }] }, { results: [{ duration: 100 }] }] }],
        },
      ],
    };
    expect(specSeconds(report)).toEqual([
      { spec: 'b.spec.ts', seconds: 4.1, tests: 2 },
      { spec: 'a.spec.ts', seconds: 1.5, tests: 1 },
    ]);
  });
});

describe('scope-diff', () => {
  const paths = [
    'scripts/agent/**',
    'docs/**',
    'apps/desktop/e2e/run-check.sh',
    'scripts/*.test.mjs',
  ];
  it('lists files matching no path glob (** matches zero folders too)', () => {
    const files = [
      'scripts/agent/wt-merge.sh',
      'docs/a.md',
      'docs/x/y.md',
      'scripts/foo.test.mjs',
      'scripts/other.mjs',
      'apps/desktop/src/a.ts',
    ];
    expect(outsideScope(files, paths)).toEqual(['scripts/other.mjs', 'apps/desktop/src/a.ts']);
    expect(outsideScope(['a/b.ts'], ['**/b.ts'])).toEqual([]);
    expect(outsideScope(['b.ts'], ['**/b.ts'])).toEqual([]);
  });
  it('prints areas and the outside files', () => {
    const text = formatScopeDiff({ paths, areas: ['scene'] }, ['scripts/other.mjs']);
    expect(text).toContain('declared areas: scene');
    expect(text).toContain('outside: scripts/other.mjs');
  });
});

describe('parseReportArgs', () => {
  it('keeps the report path when --top is absent (it was dropped as index topAt + 1 = 0)', () => {
    expect(parseReportArgs(['x.json'])).toEqual({ file: 'x.json', top: Infinity });
  });
  it('reads --top before or after the path; no path means the default report', () => {
    expect(parseReportArgs(['--top', '5', 'x.json'])).toEqual({ file: 'x.json', top: 5 });
    expect(parseReportArgs(['x.json', '--top', '5'])).toEqual({ file: 'x.json', top: 5 });
    expect(parseReportArgs([])).toEqual({ file: undefined, top: Infinity });
  });
});
