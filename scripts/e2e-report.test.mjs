import { describe, expect, it } from 'vitest';
import { reportTargets, specSeconds } from './e2e-report.mjs';
import { formatScopeDiff, outsideScope } from './agent/scope-diff.mjs';

describe('e2e-report', () => {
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
