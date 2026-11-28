// Structural check (T411, decision 0011 #2): the editor window never loads the engine side (no
// GPUDevice, Engine, render host, capture frames, MIDI input or compiler client in its page), and
// the output window never loads the code editor (CodeMirror). Walks the static import graph of
// each role's entry (value imports; `import type` is erased). Fix: reach the other window through
// a protocol message (host/protocol.ts) instead of importing its module; for shared code, move the
// pure part into a module neither side-specific import drags in.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(__dirname, '..');

/** Value import specifiers of a file (static `import ... from`, side-effect imports, dynamic imports). */
function importsOf(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  const out: string[] = [];
  const stat = /(?:^|\n)\s*(import|export)\s+(type\s+)?([^'";]*?)\s*from\s*['"]([^'"]+)['"]/g;
  for (let m = stat.exec(text); m; m = stat.exec(text)) {
    if (m[2]) continue; // import type / export type
    out.push(m[4]!);
  }
  const bare = /(?:^|\n)\s*import\s+['"]([^'"]+)['"]/g;
  for (let m = bare.exec(text); m; m = bare.exec(text)) out.push(m[1]!);
  const dyn = /import\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (let m = dyn.exec(text); m; m = dyn.exec(text)) out.push(m[1]!);
  return out;
}

function resolveLocal(from: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null;
  const base = resolve(dirname(from), spec.replace(/\?raw$/, ''));
  if (spec.endsWith('?raw')) return null;
  for (const c of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    join(base, 'index.ts'),
    join(base, 'index.tsx'),
  ])
    if (existsSync(c) && !c.endsWith('/') && /\.(ts|tsx)$/.test(c)) return c;
  return null;
}

/** Every module reachable from `entry` (local files by path, packages by name). */
function graph(entry: string, opts: { skipDynamic?: (spec: string) => boolean } = {}) {
  const files = new Set<string>();
  const packages = new Set<string>();
  const via = new Map<string, string>();
  const todo = [entry];
  while (todo.length > 0) {
    const f = todo.pop()!;
    if (files.has(f)) continue;
    files.add(f);
    for (const spec of importsOf(f)) {
      if (opts.skipDynamic?.(spec)) continue;
      const local = resolveLocal(f, spec);
      if (local) {
        if (!via.has(local)) via.set(local, f);
        todo.push(local);
      } else if (!spec.startsWith('.')) {
        packages.add(spec);
        if (!via.has(spec)) via.set(spec, f);
      }
    }
  }
  const chain = (m: string) => {
    const out = [m];
    let cur = m;
    while (via.has(cur) && out.length < 30) out.push((cur = via.get(cur)!));
    return out.map((x) => (x.startsWith('/') ? relative(SRC, x) : x)).join(' <- ');
  };
  return { files, packages, chain };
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
    const imports = importsOf(join(SRC, 'main.tsx'));
    expect(imports).toEqual(expect.arrayContaining(['./output-main', './editor-main']));
    const g = graph(join(SRC, 'main.tsx'), {
      skipDynamic: (s) => s === './output-main' || s === './editor-main',
    });
    expect(OUTPUT_ONLY.filter((m) => g.files.has(join(SRC, m)))).toEqual([]);
  });
});
