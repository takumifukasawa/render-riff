// Structural check (T411, decision 0011 #2): the editor window never loads the engine side (no
// GPUDevice, Engine, render host, capture frames, MIDI input or compiler client in its page), and
// the output window never loads the code editor (CodeMirror). Walks the static import graph of
// each role's entry (value imports; `import type` is erased). Fix: reach the other window through
// a protocol message (host/protocol.ts) instead of importing its module; for shared code, move the
// pure part into a module neither side-specific import drags in.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createGraphIo, importsOf, walkImportGraph } from './import-graph';

const SRC = path.join(__dirname, '..');
const join = path.join;
const io = createGraphIo(fs, path);

/** Every module reachable from `entry` (the shared walker, `import-graph.ts`). */
function graph(entry: string, opts: { skipDynamic?: (spec: string) => boolean } = {}) {
  const g = walkImportGraph(io, entry, opts);
  return { files: g.files, packages: g.packages, chain: (m: string) => g.chain(m, SRC) };
}

/** Engine-side modules: only the output window may load them. */
const OUTPUT_ONLY = [
  'host/render-host.ts',
  'host/app-host.ts',
  'host/engine-service.ts',
  'host/output-boot.ts',
  'engine/engine.ts',
  'engine/index.ts',
  'midi/midi-input.ts',
  'capture/capture-source.ts',
  'capture/shared-sources.ts',
  'compiler-client.ts',
  'live/apply-controller.ts',
  'stage3/stage3-runtime.ts',
  'stage3/view/stage3-view.ts',
  // SC01: the output's copy of the scene (the editor owns the document: scene/scene-store.ts)
  'scene/scene-mirror.ts',
  // SC02: the output renders the mirror's entities
  'stage3/scene/mesh-pass.ts',
  // SC08: the scene view's off-screen canvas + frame sender (the editor only receives)
  'host/scene-tab-output.ts',
];

describe('window split: what each window loads (T411)', () => {
  it('the editor entry reaches no engine-side module', () => {
    // test hooks are dynamic imports behind a build flag; they are checked like the rest
    const g = graph(join(SRC, 'editor-main.tsx'));
    const bad = OUTPUT_ONLY.filter((m) => g.files.has(join(SRC, m))).map((m) =>
      g.chain(join(SRC, m)),
    );
    expect(bad, 'the editor reaches the engine side: send a protocol message instead').toEqual([]);
    expect([...g.packages].filter((p) => p === '@render-riff/gpu-pass')).toEqual([]);
  });

  it('the output entry reaches no code editor (CodeMirror)', () => {
    const g = graph(join(SRC, 'output-main.tsx'));
    const cm = [...g.packages].filter(
      (p) => p.startsWith('@codemirror/') || p === '@lezer/highlight',
    );
    expect(cm.map((p) => g.chain(p))).toEqual([]);
    expect(g.files.has(join(SRC, 'editor/EditorView.tsx'))).toBe(false);
    expect(g.files.has(join(SRC, 'App.tsx'))).toBe(false);
  });

  it('the shared entry only picks a role (each role is its own chunk)', () => {
    const imports = importsOf(io.read(join(SRC, 'main.tsx')));
    expect(imports).toEqual(expect.arrayContaining(['./output-main', './editor-main']));
    const g = graph(join(SRC, 'main.tsx'), {
      skipDynamic: (s) => s === './output-main' || s === './editor-main',
    });
    expect(OUTPUT_ONLY.filter((m) => g.files.has(join(SRC, m)))).toEqual([]);
  });
});
