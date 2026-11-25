// Bundles a TS tool (it imports @render-riff/frame-format sources) with rolldown and runs it.
// Usage: node tools/run.mjs tools/stream-check.ts [args...]
import console from 'node:console';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { build } from 'rolldown';

const [entry, ...args] = process.argv.slice(2);
if (!entry) {
  console.error('usage: node tools/run.mjs <tool.ts> [args...]');
  process.exit(2);
}
const dir = mkdtempSync(join(tmpdir(), 'rr-tool-'));
const file = join(dir, 'tool.mjs');
try {
  await build({
    input: resolve(entry),
    platform: 'node',
    logLevel: 'warn',
    output: { file, format: 'esm' },
  });
  process.argv = [process.argv[0], file, ...args];
  await import(pathToFileURL(file).href);
} finally {
  process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
}
