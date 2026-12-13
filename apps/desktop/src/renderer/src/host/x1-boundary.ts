// Renderer-neutrality ratchets C1-C6 (decision 0030 §4, tasks X1-1 / X1-2). Pure rules over the
// shared import walker (`import-graph.ts`); `x1-boundary.test.ts` runs them on the real tree and on
// fixtures. Test-only: nothing in the app imports this module.
//
// C1-C4 and C6 yield hits keyed `<file> -> <target>` or `<file>`; C5 yields per-file counts keyed
// `<file> [<kind>]`. Paths are relative to `apps/desktop/src` (package files: to the repo root,
// `packages/...`), `/` separators. The checked-in baseline (`x1-boundary.baseline.json`) lists
// today's hits per rule, split into `leak` (renderer coupling that must go) and `misplaced`
// (neutral data / code that lives in a renderer package or directory and moves to
// `packages/features`). A hit not in the baseline (C5: a count above it) fails; a baseline entry
// that no longer occurs (C5: a count below it) fails too, so the baseline only shrinks.
import type { GraphIo } from './import-graph';
import { importEdgesOf, resolveLocal, sourceFilesUnder, walkImportGraph } from './import-graph';

export const X1_RULES = ['C1', 'C2', 'C3', 'C4', 'C5', 'C6'] as const;
export type X1Rule = (typeof X1_RULES)[number];
/** Rules whose baseline is a key list (C5 keeps per-key counts). */
type ListRule = Exclude<X1Rule, 'C5'>;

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

/** Packages the protocol may import (0030 §4 C4), besides `shared/**` and `host/protocol/**`. */
export const PROTOCOL_PACKAGES = [
  '@render-riff/scene',
  '@render-riff/timeline',
  '@render-riff/params',
  '@render-riff/features',
] as const;

/** Folders under `apps/desktop/src` scanned by C5 besides the editor value graph (0030 §4). */
export const C5_DIRS = ['main', 'shared', 'preload'] as const;
/** Packages scanned by C5 (their `src`). */
export const C5_PACKAGES = ['features', 'scene', 'timeline', 'params'] as const;

/** C5 identifier kinds: the key suffix and the pattern (run on comment-stripped text). */
const C5_KINDS: [string, RegExp][] = [
  ['GPU*', /\bGPU[A-Z]\w*/g],
  ['navigator.gpu', /\bnavigator\.gpu\b/g],
  ['wgsl', /wgsl/gi],
  ["'WebGPU'", /(['"`])WebGPU\1/g],
];

/**
 * The one C5 exemption (X1-4, decision 0030 §3): a target profile's `shaderTarget` names the
 * template family that target wraps the GLSL bodies in (`'wgsl'` for the editor's renderer). It
 * declares a target; it is not a renderer leak. Only in the profile module, and only the
 * `ShaderTarget` union and `shaderTarget:` property values: any other wgsl text there, and a
 * `shaderTarget: 'wgsl'` in any other file, still counts.
 */
export const C5_TARGET_DECLARATION = {
  file: 'packages/features/src/profiles.ts',
  declarations: [/\btype ShaderTarget\s*=[^;]*;/g, /\bshaderTarget\s*:\s*(['"])wgsl\1/g],
} as const;

/** `text` (comments stripped) without the target declarations C5 exempts in `file`. */
function withoutTargetDeclarations(file: string, text: string): string {
  if (file !== C5_TARGET_DECLARATION.file) return text;
  let out = text;
  for (const re of C5_TARGET_DECLARATION.declarations)
    out = out.replace(re, (m) => m.replace(/(['"])wgsl\1/g, "''"));
  return out;
}

/** The command that rewrites the baseline (shrink only; `all` also accepts current new hits). */
export const REGENERATE =
  'X1_UPDATE_BASELINE=1 npx vitest run apps/desktop/src/renderer/src/host/x1-boundary.test.ts';

/** One hit; C5 hits carry the per-file count of their kind. */
export type X1Hit = { rule: X1Rule; key: string; detail: string; count?: number };

export type X1Baseline = Record<ListRule, { leak: string[]; misplaced: string[] }> & {
  C5: { leak: Record<string, number>; misplaced: Record<string, number> };
};

const FIX: Record<X1Rule, string> = {
  C1: 'move the neutral data / function to packages/features (decision 0030 §2) and import it from there, or reach the renderer through a protocol message (host/protocol.ts); keep renderer code in the renderer',
  C2: 'use a DTO type from packages/features or a protocol-owned DTO instead of the renderer type (decision 0030 §4 C2)',
  C3: 'read the neutral data from packages/features (decision 0030 §2); main / shared / preload / utility never import a renderer package',
  C4: 'protocol additions are plain DTOs: declare the type in host/protocol.ts or host/protocol/** (or shared/**, packages/{scene,timeline,params,features}) with no GPU identifiers or format strings, and let the renderer type `satisfies` it (decision 0030 §4 C4)',
  C5: 'refer to the renderer by catalogue feature / param / slot id, tag shader text with its language ({language, text}) in a protocol DTO, or keep the code in the renderer (decision 0030 §4 C5)',
  C6: 'move the neutral part out of the renderer directory (to packages/features or a neutral module), or send a protocol message (host/protocol.ts); keep renderer code in the renderer',
};

const WHAT: Record<X1Rule, string> = {
  C1: 'the editor value graph value-imports a renderer package',
  C2: 'a file of the editor value graph imports a renderer package type (`import type`)',
  C3: 'main / shared / preload / utility imports a renderer package',
  C4: 'the protocol imports a type from outside the neutral modules',
  C5: "editor-visible code names a GPU / WGSL / 'WebGPU' identifier",
  C6: 'the editor value graph reaches a renderer-directory file',
};

function backendOf(spec: string): string | null {
  return BACKEND_PACKAGES.find((p) => spec === p || spec.startsWith(`${p}/`)) ?? null;
}

function isTestFile(file: string): boolean {
  return /\.test\.tsx?$/.test(file);
}

/**
 * `text` without `//` and `/* *\/` comments; string and template literals are kept (a `'WebGPU'`
 * literal is what C5 counts). Approximate lexer: regex literals and `${}` nesting are not parsed.
 */
export function stripComments(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    const next = text[i + 1];
    if (c === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (c === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 2;
    } else if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      while (j < text.length && text[j] !== c && !(c !== '`' && text[j] === '\n'))
        j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

function isProtocolFile(inRenderer: string): boolean {
  return inRenderer === 'host/protocol.ts' || inRenderer.startsWith('host/protocol/');
}

function protocolPackage(spec: string): boolean {
  return PROTOCOL_PACKAGES.some((p) => spec === p || spec.startsWith(`${p}/`));
}

/** All current hits of C1-C6 under `desktopSrc` (= `apps/desktop/src`; packages at `../../../packages`). */
export function collectX1Hits(io: GraphIo, desktopSrc: string): X1Hit[] {
  const rendererSrc = io.join(desktopSrc, 'renderer', 'src');
  const repoRoot = io.join(desktopSrc, '..', '..', '..');
  const slash = (p: string) => p.split('\\').join('/');
  const rel = (f: string) => {
    const r = slash(io.relative(desktopSrc, f));
    return r.startsWith('../') ? slash(io.relative(repoRoot, f)) : r;
  };
  const inRendererOf = (f: string) => slash(io.relative(rendererSrc, f));
  const hits: X1Hit[] = [];
  const add = (rule: X1Rule, key: string, detail: string, count?: number) => {
    if (!hits.some((h) => h.rule === rule && h.key === key))
      hits.push(count === undefined ? { rule, key, detail } : { rule, key, detail, count });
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

  // C4: host/protocol.ts (+ host/protocol/**) imports (value and type) only neutral modules
  const protocolEntry = io.join(rendererSrc, 'host', 'protocol.ts');
  const protocolFiles = [
    ...(io.exists(protocolEntry) ? [protocolEntry] : []),
    ...sourceFilesUnder(io, io.join(rendererSrc, 'host', 'protocol')),
  ];
  for (const f of protocolFiles)
    for (const e of importEdgesOf(io.read(f))) {
      if (!e.spec.startsWith('.')) {
        if (protocolPackage(e.spec)) continue;
        const pkg = e.spec.startsWith('@') ? e.spec.split('/').slice(0, 2).join('/') : e.spec;
        add('C4', `${rel(f)} -> ${pkg}`, `${rel(f)} -> ${pkg} ('${e.spec}')`);
        continue;
      }
      const target = resolveLocal(io, f, e.spec);
      if (target && (rel(target).startsWith('shared/') || isProtocolFile(inRendererOf(target))))
        continue;
      const to = target ? rel(target) : e.spec;
      add('C4', `${rel(f)} -> ${to}`, `${rel(f)} -> ${to} ('${e.spec}')`);
    }

  // C5: per-file counts of GPU identifiers / navigator.gpu / wgsl / 'WebGPU' (comments stripped)
  const c5Files = new Set<string>([...editor.files, ...protocolFiles]);
  for (const dir of C5_DIRS)
    for (const f of sourceFilesUnder(io, io.join(desktopSrc, dir))) c5Files.add(f);
  for (const p of C5_PACKAGES)
    for (const f of sourceFilesUnder(io, io.join(repoRoot, 'packages', p, 'src'))) c5Files.add(f);
  for (const f of c5Files) {
    if (isTestFile(f)) continue;
    const text = withoutTargetDeclarations(rel(f), stripComments(io.read(f)));
    for (const [kind, re] of C5_KINDS) {
      const n = text.match(re)?.length ?? 0;
      if (n > 0) add('C5', `${rel(f)} [${kind}]`, `${rel(f)} [${kind}]`, n);
    }
  }

  return hits.sort((a, b) => (a.rule + a.key < b.rule + b.key ? -1 : 1));
}

export function emptyBaseline(): X1Baseline {
  const e = () => ({ leak: [] as string[], misplaced: [] as string[] });
  return { C1: e(), C2: e(), C3: e(), C4: e(), C5: { leak: {}, misplaced: {} }, C6: e() };
}

/** Failure lines: hits not in the baseline, and baseline entries that no longer occur. */
export function compareX1Baseline(hits: X1Hit[], baseline: X1Baseline): string[] {
  const out: string[] = [];
  for (const rule of X1_RULES) {
    if (rule === 'C5') {
      const base = baseline.C5 ?? { leak: {}, misplaced: {} };
      const known: Record<string, number> = { ...base.leak, ...base.misplaced };
      const now = new Map(hits.filter((h) => h.rule === 'C5').map((h) => [h.key, h.count ?? 0]));
      for (const k of [...new Set([...now.keys(), ...Object.keys(known)])].sort()) {
        const n = now.get(k) ?? 0;
        const b = known[k] ?? 0;
        if (n > b)
          out.push(`C5 count grew: ${k}: ${n} (baseline ${b}): ${WHAT.C5}. Fix: ${FIX.C5}.`);
        else if (n < b)
          out.push(`C5 count fell: ${k}: ${n} (baseline ${b}). Shrink the baseline: ${REGENERATE}`);
      }
      continue;
    }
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
    if (rule === 'C5') {
      const base = baseline.C5 ?? { leak: {}, misplaced: {} };
      const now = new Map(hits.filter((h) => h.rule === 'C5').map((h) => [h.key, h.count ?? 0]));
      for (const cls of ['leak', 'misplaced'] as const)
        for (const [k, b] of Object.entries(base[cls])) {
          const n = now.get(k) ?? 0;
          const kept = mode === 'all' ? n : Math.min(n, b); // shrink never raises a count
          if (kept > 0) next.C5[cls][k] = kept;
        }
      if (mode === 'all')
        for (const [k, n] of now)
          if (!(k in base.leak) && !(k in base.misplaced)) next.C5.leak[k] = n;
      next.C5.leak = sortKeys(next.C5.leak);
      next.C5.misplaced = sortKeys(next.C5.misplaced);
      continue;
    }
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

function sortKeys(r: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(r).sort(([a], [b]) => (a < b ? -1 : 1)));
}
