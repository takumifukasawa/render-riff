// The bridge never launches Electron (focus rule, decision 0021 E): no process spawning and no
// Electron import in its own sources, nor in what it and the app's main process load from the
// installed package `app-mcp-bridge` (its dist: `mcp`, `host` and the `contract` both import).
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const LAUNCHES: readonly RegExp[] = [
  /['"](node:)?child_process['"]/,
  /['"]electron['"]/,
  /(?<!\.)\b(spawn|exec|execFile|fork)\(/,
];

const launches = (text: string): string[] =>
  text.split('\n').filter((line) => LAUNCHES.some((re) => re.test(line)));

const DIST = resolve(dirname(fileURLToPath(import.meta.resolve('app-mcp-bridge/mcp'))), '..');
const FOLDERS = {
  'tools/rr-mcp/src': dirname(fileURLToPath(import.meta.url)),
  'app-mcp-bridge dist/mcp': join(DIST, 'mcp'),
  'app-mcp-bridge dist/host': join(DIST, 'host'),
  'app-mcp-bridge dist/contract': join(DIST, 'contract'),
};

describe('nothing here launches a process or imports Electron', () => {
  it.each(Object.entries(FOLDERS))('%s', (_name, dir) => {
    const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(
      (f) => /\.[jt]s$/.test(f) && !/\.(test|d)\.ts$/.test(f),
    );
    expect(files.length).toBeGreaterThan(1);
    for (const f of files) expect(launches(readFileSync(join(dir, f), 'utf8')), f).toEqual([]);
  });

  it('the check sees imports and calls, not look-alikes', () => {
    expect(launches("/^a$/.exec(name)\nconst electron = 'electronics';")).toEqual([]);
    for (const line of [
      "import { spawn } from 'node:child_process';",
      'await import("child_process");',
      "const { app } = require('electron');",
      "import 'electron';",
      "spawn('x')",
    ])
      expect(launches(line), line).toEqual([line]);
  });
});
