// Structural check (F6-4, plan f6-export): the output side's core (what a page without Electron
// boots: the engine service, the render host, the Engine, the surfaces and the in-process ports)
// must not reach React, `editor/`, `main/`, `preload/` or `window.api` through value imports.
// Electron-only pieces are passed in as arguments (`EngineServiceDeps`, `output-boot.ts` gives
// today's values). Fix a hit: move the shared piece to a neutral module, or take it as an
// argument with the Electron default set in `output-boot.ts`. Walker: `import-graph.ts`.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createGraphIo, stripComments, walkImportGraph, type GraphIo } from './import-graph';

const SRC = path.join(__dirname, '..'); // renderer/src
const DESKTOP_SRC = path.join(SRC, '..', '..'); // apps/desktop/src

/** The output core's entry modules (what `apps/player-spike` / the F6 player imports). */
export const OUTPUT_CORE_ENTRIES = [
  'host/engine-service.ts',
  'host/app-host.ts',
  'host/render-host.ts',
  'host/surfaces.ts',
  'host/transport.ts',
  'engine/index.ts',
] as const;

/**
 * Hits allowed on purpose, with the reason. Keys: `<rel path> [<rule>]` (rel to apps/desktop/src).
 * Type-only imports are not hits (erased at build time). An entry here needs a reason a reviewer
 * accepts; the second test fails when an entry no longer occurs.
 */
const ALLOWED: Record<string, string> = {
  // G2a's custom module compiler defaults to the output window's preload compiler
  // (`defaultModuleCompiler`, `typeof window` guarded: null without it). Outside F6-4's files
  // (stage3/vfx, changed in parallel by G2b); the web player passes its compiler there in F6-6.
  'renderer/src/stage3/vfx/module-files.ts [window.api]':
    'G2a module compiler default; threaded through in F6-6',
};

/** Packages the output core must not import (React and its renderers). */
const FORBIDDEN_PACKAGE = /^(react|react-dom|react\/|react-dom\/)/;

function collectHits(io: GraphIo = createGraphIo(fs, path)): string[] {
  const hits = new Map<string, string>();
  for (const entry of OUTPUT_CORE_ENTRIES) {
    const g = walkImportGraph(io, path.join(SRC, entry));
    for (const p of g.packages)
      if (FORBIDDEN_PACKAGE.test(p)) hits.set(`${p} [react]`, g.chain(p, DESKTOP_SRC));
    for (const f of g.files) {
      const rel = path.relative(DESKTOP_SRC, f).split(path.sep).join('/');
      const rule = rel.startsWith('renderer/src/editor/')
        ? 'editor'
        : rel.startsWith('main/')
          ? 'main'
          : rel.startsWith('preload/')
            ? 'preload'
            : /\bwindow\.api\b/.test(stripComments(io.read(f)))
              ? 'window.api'
              : null;
      if (rule) hits.set(`${rel} [${rule}]`, g.chain(f, DESKTOP_SRC));
    }
  }
  return [...hits]
    .filter(([key]) => !(key in ALLOWED))
    .map(([key, chain]) => `${key}: ${chain}`)
    .sort();
}

describe('output core boundary (F6-4)', () => {
  it('the output core reaches no React, editor/, main/, preload/ or window.api', () => {
    expect(
      collectHits(),
      'pass it as an argument (EngineServiceDeps) or move it to a neutral module',
    ).toEqual([]);
  });

  it('every allowed exception still occurs (the list only shrinks)', () => {
    const io = createGraphIo(fs, path);
    const reached = new Set<string>();
    for (const entry of OUTPUT_CORE_ENTRIES) {
      const g = walkImportGraph(io, path.join(SRC, entry));
      for (const f of g.files) reached.add(path.relative(DESKTOP_SRC, f).split(path.sep).join('/'));
      for (const p of g.packages) reached.add(p);
    }
    const stale = Object.keys(ALLOWED).filter((k) => !reached.has(k.replace(/ \[.*\]$/, '')));
    expect(stale).toEqual([]);
  });

  it('catches a React import, an editor/ import and a window.api use (probe)', () => {
    const real = createGraphIo(fs, path);
    const target = path.join(SRC, 'host/engine-service.ts');
    const probe = `import 'react';\nimport '../editor/functions/sessions';\nconst probeApi = window.api;\n${real.read(target)}`;
    const io = { ...real, read: (f: string) => (f === target ? probe : real.read(f)) };
    const keys = collectHits(io).map((h) => h.slice(0, h.indexOf(':')));
    expect(keys).toEqual([
      'react [react]',
      'renderer/src/editor/functions/sessions.ts [editor]',
      'renderer/src/host/engine-service.ts [window.api]',
    ]);
  });
});
