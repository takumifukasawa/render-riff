/**
 * S1b: the boundary between the reusable API layer and render-riff. `REUSABLE_FILES` is the list
 * stage S2 moves to the shared package: these files import only each other, `node:` and the MCP
 * SDK, and carry no name of this app.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(import.meta.dirname, '../../../../..');

/** The S2 move list. */
const REUSABLE_FILES = [
  // the contract
  'apps/desktop/src/shared/api/contract.ts',
  'apps/desktop/src/shared/api/seq.ts',
  // the app side: main
  'apps/desktop/src/main/api/call-log.ts',
  'apps/desktop/src/main/api/discovery.ts',
  'apps/desktop/src/main/api/enable.ts',
  'apps/desktop/src/main/api/endpoint.ts',
  'apps/desktop/src/main/api/identity.ts',
  'apps/desktop/src/main/api/navigation.ts',
  'apps/desktop/src/main/api/open-endpoint.ts',
  'apps/desktop/src/main/api/router.ts',
  'apps/desktop/src/main/api/rpc.ts',
  'apps/desktop/src/main/api/window-bridge.ts',
  // the app side: a window
  'apps/desktop/src/renderer/src/api/registry.ts',
  // the MCP side
  'tools/rr-mcp/src/args.ts',
  'tools/rr-mcp/src/bridge.ts',
  'tools/rr-mcp/src/client.ts',
  'tools/rr-mcp/src/instance.ts',
  'tools/rr-mcp/src/mcp-app.ts',
  'tools/rr-mcp/src/rpc-error.ts',
  'tools/rr-mcp/src/run-cli.ts',
  'tools/rr-mcp/src/server.ts',
  'tools/rr-mcp/src/tools.ts',
];

const APP_NAMES: readonly RegExp[] = [
  /render-riff/,
  /RENDER_RIFF/,
  /Render Riff/,
  /(?<![A-Za-z0-9_$])rr\./,
  /noEditor/,
  /noOutput/,
  /(['"`])(editor|output)\1/,
];
const PACKAGES = /^(node:|@modelcontextprotocol\/sdk\/)/;

const FIX =
  'This file moves to the shared package (S2), so it must not know render-riff. Pass the name or ' +
  'value in: through ApiAppIdentity (main/api/identity.ts; ours is app-identity.ts), McpApp ' +
  '(tools/rr-mcp/src/mcp-app.ts; ours is app.ts) or an argument. A type or helper both sides need ' +
  'goes to shared/api/contract.ts; app code goes to setup.ts, protocol.ts or a *-handlers.ts file.';

/** The source without its comments. */
function withoutComments(file: string, text: string): string {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  return ts.createPrinter({ removeComments: true }).printFile(source);
}

/** What ties `file` to this app: foreign imports and names. */
function appTies(file: string, text: string, reusable: readonly string[]): string[] {
  const found: string[] = [];
  for (const { fileName } of ts.preProcessFile(text, true, true).importedFiles) {
    if (PACKAGES.test(fileName)) continue;
    const target = `${relative(ROOT, resolve(ROOT, file, '..', fileName))}.ts`.replaceAll(
      '\\',
      '/',
    );
    if (!fileName.startsWith('.') || !reusable.includes(target)) found.push(`imports ${fileName}`);
  }
  const code = withoutComments(file, text).split('\n');
  for (const line of code)
    for (const name of APP_NAMES) if (name.test(line)) found.push(`${name}: ${line.trim()}`);
  return found;
}

describe('the reusable API files (S1b)', () => {
  it.each(REUSABLE_FILES)('%s knows nothing of render-riff', (file) => {
    expect(existsSync(join(ROOT, file)), `${file} is gone: update REUSABLE_FILES`).toBe(true);
    const ties = appTies(file, readFileSync(join(ROOT, file), 'utf8'), REUSABLE_FILES);
    expect(ties, `${file}:\n${ties.join('\n')}\n${FIX}`).toEqual([]);
  });

  it('the check sees imports and names, not comments or look-alikes', () => {
    const file = 'apps/desktop/src/main/api/router.ts';
    const ties = (text: string) => appTies(file, text, REUSABLE_FILES);
    expect(
      ties("import { x } from './rpc'; // render-riff's 'editor'\nerr.code; /* rr.hello */"),
    ).toEqual([]);
    expect(ties("import type { X } from './setup';")).toEqual(['imports ./setup']);
    expect(ties("import { app } from 'electron';")).toEqual(['imports electron']);
    for (const text of ["f('rr.hello')", "f('noEditor')", 'f("output")', '`~/.render-riff`'])
      expect(ties(text), text).toHaveLength(1);
  });
});
