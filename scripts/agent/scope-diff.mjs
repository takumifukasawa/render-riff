// scope-diff.mjs (TS03): "declared vs actual" for wt-merge.sh. Informational; never fails.
//   node scripts/agent/scope-diff.mjs <task-scope.json> < changed-files-one-per-line
// Files matching none of the scope's `paths` globs (same glob semantics as harness `on` and
// e2e-select.mjs: `**/` also matches zero folders), plus the declared `areas` when present.
import console from 'node:console';
import process from 'node:process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { globToRegExp } from '../e2e-select.mjs';

/** Files matching none of the globs. */
export function outsideScope(files, paths) {
  const res = (paths ?? []).map(globToRegExp);
  return files.filter((f) => !res.some((re) => re.test(f)));
}

/** Report text (empty when nothing to say). */
export function formatScopeDiff(scope, files) {
  const out = outsideScope(files, scope.paths);
  const lines = [
    `declared vs actual: ${files.length} changed, ${out.length} outside the declared paths`,
  ];
  if (scope.areas?.length) lines.push(`  declared areas: ${scope.areas.join(', ')}`);
  for (const f of out) lines.push(`  outside: ${f}`);
  return lines.join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const scope = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  const files = readFileSync(0, 'utf8').split('\n').filter(Boolean);
  console.log(formatScopeDiff(scope, files));
}
