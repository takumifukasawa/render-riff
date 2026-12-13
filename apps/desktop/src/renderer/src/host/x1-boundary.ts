// Renderer-neutrality ratchets C1, C2, C3, C6 (decision 0030 §4, task X1-1). Pure rules over the
// shared import walker (`import-graph.ts`); `x1-boundary.test.ts` runs them on the real tree and on
// fixtures. Test-only: nothing in the app imports this module.
//
// Each rule yields hits keyed `<file> -> <target>` (paths relative to `apps/desktop/src`, `/`
// separators). The checked-in baseline (`x1-boundary.baseline.json`) lists today's hits per rule,
// split into `leak` (renderer coupling that must go) and `misplaced` (neutral data / code that
// lives in a renderer package or directory and moves to `packages/features`). A hit not in the
// baseline fails; a baseline entry that no longer occurs fails too, so the baseline only shrinks.
import type { GraphIo } from './import-graph';
import { importEdgesOf, sourceFilesUnder, walkImportGraph } from './import-graph';

export const X1_RULES = ['C1', 'C2', 'C3', 'C6'] as const;
export type X1Rule = (typeof X1_RULES)[number];

/** Renderer backend packages (0030 §4 C1-C3). */
export const BACKEND_PACKAGES = [
  '@render-riff/gpu-pass',
  '@render-riff/render-graph',
  '@render-riff/vfx',
  '@render-riff/field',
] as const;

/** Renderer directories / files under `renderer/src` (0030 §4 C6). A trailing `/` = the folder. */
export const RENDERER_PATHS = [
  'stage3/',
  'engine/',
  'capture/view/',
  ...[
    'render-host',
    'app-host',
    'host-graph',
    'encode-pass',
    'present-pass',
    'canvas-target',
    'surfaces',
    'monitor-windows',
    'frame-capture',
    'user-passes',
    'sdf-maps',
    'gbuffer-probe',
    'graph-test-hook',
  ].map((f) => `host/${f}.ts`),
] as const;

/** Folders under `apps/desktop/src` checked by C3 (0030 §4). */
export const C3_DIRS = ['main', 'shared', 'preload', 'utility'] as const;

/** The command that rewrites the baseline (shrink only; `all` also accepts current new hits). */
export const REGENERATE =
  'X1_UPDATE_BASELINE=1 npx vitest run apps/desktop/src/renderer/src/host/x1-boundary.test.ts';

export type X1Hit = { rule: X1Rule; key: string; detail: string };

export type X1Baseline = Record<X1Rule, { leak: string[]; misplaced: string[] }>;

const FIX: Record<X1Rule, string> = {
  C1: 'move the neutral data / function to packages/features (decision 0030 §2) and import it from there, or reach the renderer through a protocol message (host/protocol.ts); keep renderer code in the renderer',
  C2: 'use a DTO type from packages/features or a protocol-owned DTO instead of the renderer type (decision 0030 §4 C2)',
  C3: 'read the neutral data from packages/features (decision 0030 §2); main / shared / preload / utility never import a renderer package',
  C6: 'move the neutral part out of the renderer directory (to packages/features or a neutral module), or send a protocol message (host/protocol.ts); keep renderer code in the renderer',
};

const WHAT: Record<X1Rule, string> = {
  C1: 'the editor value graph value-imports a renderer package',
  C2: 'a file of the editor value graph imports a renderer package type (`import type`)',
  C3: 'main / shared / preload / utility imports a renderer package',
  C6: 'the editor value graph reaches a renderer-directory file',
};

function backendOf(spec: string): string | null {
  return BACKEND_PACKAGES.find((p) => spec === p || spec.startsWith(`${p}/`)) ?? null;
}

function isTestFile(file: string): boolean {
  return /\.test\.tsx?$/.test(file);
}

/** All current hits of C1, C2, C3, C6 under `desktopSrc` (= `apps/desktop/src`). */
export function collectX1Hits(io: GraphIo, desktopSrc: string): X1Hit[] {
  const rendererSrc = io.join(desktopSrc, 'renderer', 'src');
  const rel = (f: string) => io.relative(desktopSrc, f).split('\\').join('/');
  const hits: X1Hit[] = [];
  const add = (rule: X1Rule, key: string, detail: string) => {
    if (!hits.some((h) => h.rule === rule && h.key === key)) hits.push({ rule, key, detail });
  };

  const editor = walkImportGraph(io, io.join(rendererSrc, 'editor-main.tsx'));
  for (const f of editor.files) {
    if (isTestFile(f)) continue;
    for (const e of importEdgesOf(io.read(f))) {
      const pkg = backendOf(e.spec);
      if (!pkg) continue;
      const key = `${rel(f)} -> ${pkg}`;
      if (e.type) add('C2', key, `${key} (import type '${e.spec}')`);
      else add('C1', key, `${key} ('${e.spec}' via ${editor.chain(f, desktopSrc)})`);
    }
    const inRenderer = io.relative(rendererSrc, f).split('\\').join('/');
    if (RENDERER_PATHS.some((p) => (p.endsWith('/') ? inRenderer.startsWith(p) : inRenderer === p)))
      add('C6', rel(f), `${rel(f)} (via ${editor.chain(f, desktopSrc)})`);
  }

  for (const dir of C3_DIRS)
    for (const f of sourceFilesUnder(io, io.join(desktopSrc, dir)))
      for (const e of importEdgesOf(io.read(f))) {
        const pkg = backendOf(e.spec);
        if (!pkg) continue;
        const key = `${rel(f)} -> ${pkg}`;
        add('C3', key, `${key} (${e.type ? 'import type ' : ''}'${e.spec}')`);
      }

  return hits.sort((a, b) => (a.rule + a.key < b.rule + b.key ? -1 : 1));
}

export function emptyBaseline(): X1Baseline {
  const e = () => ({ leak: [] as string[], misplaced: [] as string[] });
  return { C1: e(), C2: e(), C3: e(), C6: e() };
}

/** Failure lines: hits not in the baseline, and baseline entries that no longer occur. */
export function compareX1Baseline(hits: X1Hit[], baseline: X1Baseline): string[] {
  const out: string[] = [];
  for (const rule of X1_RULES) {
    const base = baseline[rule] ?? { leak: [], misplaced: [] };
    const known = new Set([...base.leak, ...base.misplaced]);
    const now = hits.filter((h) => h.rule === rule);
    for (const h of now)
      if (!known.has(h.key))
        out.push(`${rule} new hit: ${WHAT[rule]}: ${h.detail}. Fix: ${FIX[rule]}.`);
    const current = new Set(now.map((h) => h.key));
    for (const k of known)
      if (!current.has(k))
        out.push(
          `${rule} baseline entry no longer occurs: ${k}. Shrink the baseline: ${REGENERATE}`,
        );
  }
  return out;
}

/**
 * The baseline after an update. `shrink`: drops entries that no longer occur, keeps each kept
 * entry's leak / misplaced class, adds nothing. `all`: also adds current new hits (as `leak`;
 * reclassify by hand), for the first generation or an exception recorded in docs/decisions.
 */
export function updateX1Baseline(
  hits: X1Hit[],
  baseline: X1Baseline,
  mode: 'shrink' | 'all',
): X1Baseline {
  const next = emptyBaseline();
  for (const rule of X1_RULES) {
    const base = baseline[rule] ?? { leak: [], misplaced: [] };
    const current = new Set(hits.filter((h) => h.rule === rule).map((h) => h.key));
    next[rule].leak = base.leak.filter((k) => current.has(k));
    next[rule].misplaced = base.misplaced.filter((k) => current.has(k));
    if (mode === 'all') {
      const known = new Set([...base.leak, ...base.misplaced]);
      for (const k of current) if (!known.has(k)) next[rule].leak.push(k);
    }
    next[rule].leak.sort();
    next[rule].misplaced.sort();
  }
  return next;
}
