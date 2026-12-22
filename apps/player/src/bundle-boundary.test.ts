// Structural check (F6-7, plan f6-export): the web player's bundle graph (everything `index.html`'s
// entry reaches through value imports, as Vite bundles it) reaches no React, no Electron, nothing
// under apps/desktop `main/`, `preload/` or `renderer/src/editor/`, and no file that reads
// `window.api`. The player passes its own parts instead (`boot.ts`: web parts, the shader table,
// the editor port). Fix a hit: take the piece as an argument of the engine service
// (`EngineServiceDeps`) or move it to a neutral module. The output core alone is checked by
// `apps/desktop/src/renderer/src/host/output-core-boundary.test.ts`; walker: `import-graph.ts`.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createGraphIo,
  stripComments,
  walkImportGraph,
  type GraphIo,
} from '../../desktop/src/renderer/src/host/import-graph';

const PLAYER = path.join(__dirname, '..');
const REPO = path.join(PLAYER, '..', '..');
const DESKTOP_SRC = path.join(REPO, 'apps/desktop/src');

/** The page's module entry (`<script type="module" src>` of index.html). */
function pageEntry(io: GraphIo): string {
  const html = io.read(path.join(PLAYER, 'index.html'));
  const m = /<script\s+type="module"\s+src="([^"]+)"/.exec(html);
  if (!m) throw new Error('index.html has no module script');
  return path.join(PLAYER, m[1]!);
}

const FORBIDDEN_PACKAGE = /^(react|react-dom|electron)(\/|$)/;

function collectHits(io: GraphIo = createGraphIo(fs, path)): { hits: string[]; files: number } {
  const g = walkImportGraph(io, pageEntry(io));
  const hits: string[] = [];
  for (const p of g.packages)
    if (FORBIDDEN_PACKAGE.test(p)) hits.push(`${p} [package]: ${g.chain(p, REPO)}`);
  for (const f of g.files) {
    const desk = path.relative(DESKTOP_SRC, f).split(path.sep).join('/');
    const rule = desk.startsWith('main/')
      ? 'main'
      : desk.startsWith('preload/')
        ? 'preload'
        : desk.startsWith('renderer/src/editor/')
          ? 'editor'
          : /\bwindow\.api\b/.test(stripComments(io.read(f)))
            ? 'window.api'
            : null;
    if (rule)
      hits.push(
        `${path.relative(REPO, f).split(path.sep).join('/')} [${rule}]: ${g.chain(f, REPO)}`,
      );
  }
  return { hits: hits.sort(), files: g.files.size };
}

describe('player bundle boundary (F6-7)', () => {
  it('reaches no React, Electron, main/, preload/, editor/ or window.api', () => {
    const { hits, files } = collectHits();
    expect(files).toBeGreaterThan(50); // the walk really followed the engine service
    expect(hits, 'pass it in (EngineServiceDeps / boot.ts) or move it to a neutral module').toEqual(
      [],
    );
  });

  it('catches each kind of hit (probe)', () => {
    const real = createGraphIo(fs, path);
    const entry = pageEntry(real);
    const probe = [
      "import 'react';",
      "import 'electron';",
      "import '../../desktop/src/main/script-transform';",
      "import '../../desktop/src/preload/index';",
      "import '../../desktop/src/renderer/src/editor/functions/sessions';",
      'const probeApi = window.api;',
      real.read(entry),
    ].join('\n');
    const io = { ...real, read: (f: string) => (f === entry ? probe : real.read(f)) };
    const keys = collectHits(io).hits.map((h) => h.slice(0, h.indexOf(':')));
    expect(keys).toEqual(
      expect.arrayContaining([
        'react [package]',
        'electron [package]',
        'apps/desktop/src/main/script-transform.ts [main]',
        'apps/desktop/src/preload/index.ts [preload]',
        'apps/desktop/src/renderer/src/editor/functions/sessions.ts [editor]',
        'apps/player/src/main.ts [window.api]',
      ]),
    );
  });
});
