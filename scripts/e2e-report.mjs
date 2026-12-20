// e2e-report.mjs (TS03): where run-check.sh keeps the Playwright JSON report, and per-spec seconds from it.
//   node scripts/e2e-report.mjs targets <full|subset>   -> file names (under apps/desktop/e2e/.reports/) to write
//   node scripts/e2e-report.mjs [report.json] [--top N]  -> per-spec seconds, slowest first (default: last-full-report.json)
// A subset run must not overwrite the full-run report: timings of the whole suite are what tuning needs.
import console from 'node:console';
import process from 'node:process';
import { readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Not e2e/.results: Playwright empties its outputDir at the start of every run.
export const RESULTS_DIR = 'apps/desktop/e2e/.reports';

/** File names to write for a run: the last report always; the full-run one only when every spec ran. */
export function reportTargets(isFull) {
  return isFull ? ['last-report.json', 'last-full-report.json'] : ['last-report.json'];
}

/** [{ spec, seconds, tests }] from a Playwright JSON report, slowest first (wall time = sum of test durations). */
export function specSeconds(report) {
  const rows = (report.suites ?? []).map((s) => {
    let ms = 0;
    let tests = 0;
    const walk = (suite) => {
      for (const sp of suite.specs ?? []) {
        for (const te of sp.tests ?? []) {
          tests += 1;
          ms += (te.results ?? []).reduce((a, r) => a + (r.duration ?? 0), 0);
        }
      }
      for (const c of suite.suites ?? []) walk(c);
    };
    walk(s);
    return { spec: basename(s.file ?? s.title), seconds: Math.round(ms / 100) / 10, tests };
  });
  return rows.sort((a, b) => b.seconds - a.seconds);
}

/** CLI arguments `[report.json] [--top N]` -> { file (undefined = default), top }. */
export function parseReportArgs(args) {
  const topAt = args.indexOf('--top');
  if (topAt < 0) return { file: args[0], top: Infinity };
  const rest = args.filter((_, i) => i !== topAt && i !== topAt + 1);
  return { file: rest[0], top: Number(args[topAt + 1]) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args[0] === 'targets') {
    console.log(reportTargets(args[1] === 'full').join('\n'));
  } else {
    const parsed = parseReportArgs(args);
    const top = parsed.top;
    const root = join(dirname(fileURLToPath(import.meta.url)), '..');
    const file = parsed.file ?? join(root, RESULTS_DIR, 'last-full-report.json');
    const rows = specSeconds(JSON.parse(readFileSync(file, 'utf8'))).slice(0, top);
    for (const r of rows)
      console.log(
        `${String(r.seconds).padStart(7)} s  ${String(r.tests).padStart(3)} tests  ${r.spec}`,
      );
    console.log(
      `${rows.reduce((a, r) => a + r.seconds, 0).toFixed(1)} s total (${rows.length} specs)`,
    );
  }
}
