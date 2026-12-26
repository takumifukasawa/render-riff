// Renderer-neutrality ratchets C1-C6 (decision 0030 §4, tasks X1-1 / X1-2). Pure rules over the
// shared import walker (`import-graph.ts`); `x1-boundary.test.ts` runs them on the real tree and on
// fixtures. Test-only: nothing in the app imports this module.
//
// C1-C4 yield hits keyed `<file> -> <target> {<name>}` (one per imported name: a new name from an
// already-baselined target is a new hit; `*` = namespace / side-effect / dynamic import, `default`),
// C6 `<file>`; C5 yields per-file counts keyed `<file> [<kind>]`. Paths are relative to `apps/desktop/src` (package files: to the repo root,
// `packages/...`), `/` separators. The checked-in baseline (`x1-boundary.baseline.json`) lists
// today's hits per rule, split into `leak` (renderer coupling that must go) and `misplaced`
// (neutral data / code that lives in a renderer package or directory and moves to
// `packages/features`). A hit not in the baseline (C5: a count above it) fails; a baseline entry
// that no longer occurs (C5: a count below it) fails too, so the baseline only shrinks.
import type { GraphIo, ImportEdge, ImportGraph } from './import-graph';
import {
  declaresExport,
  importEdgesOf,
  localReexportsOf,
  resolveLocal,
  sourceFilesUnder,
  stripComments,
  walkImportGraph,
} from './import-graph';

export { stripComments } from './import-graph';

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
    'view-rest',
    'app-host',
    'host-graph',
    'encode-pass',
    'present-pass',
    'canvas-target',
    'surfaces',
    'monitor-windows',
    'frame-capture',
    'graph-describe',
    'user-passes',
    'sdf-maps',
    'sdf-material-pairs',
    'sdf-pair-errors',
    'merged-diagnostics',
    'file-slots',
    'file-slots-room',
    'file-slot-rename',
    'material-files',
    'material-live',
    'material-drawn',
    'material-state',
    'material-shader-errors',
    'material-waiting',
    'material-first-read',
    'material-images',
    'material-variant',
    'texture-store',
    'texture-upload',
    'post-passes',
    'gbuffer-probe',
    'graph-test-hook',
    'dyn-res-probe',
    'post-pass-probe',
    'vfx-module-probe',
    'vfx-lane-swap-probe',
  ].map((f) => `host/${f}.ts`),
] as const;

/**
 * Files / folders of `renderer/src/host/` that are not renderer code (editor side, the protocol,
 * output-side glue without GPU objects), reviewed in RX1. Every `host/` source is in RENDERER_PATHS
 * or here, so a new host file is classified on purpose (C6 only sees RENDERER_PATHS).
 */
export const HOST_NON_RENDERER = [
  'host/engine-service/',
  'host/protocol/',
  'host/testing/',
  ...[
    'camera-triggers',
    'doc-rename',
    'editor-boot',
    'effective-values',
    'editor-link',
    'engine-client',
    'engine-port',
    'engine-service',
    'free-particles-apply',
    'free-particles-effect',
    'free-particles-source',
    'game-tab-output',
    'image-header',
    'import-graph',
    'output-boot',
    'misnamed-files',
    'panic',
    'particles-reset',
    'play-triggers',
    'file-param-sets',
    'post-params',
    'post-volume',
    'protocol',
    'render-resolution',
    'scene-restart',
    'scene-settings',
    'scene-tab-output',
    'scene-tab-stream',
    'scene-view-parts-output',
    'script-output',
    'selection-link',
    'shader-doc-state',
    'script-project',
    'time-accumulator',
    'time-skipper',
    'transport',
    'x1-boundary',
  ].map((f) => `host/${f}.ts`),
] as const;

/** Dynamic imports of `main.tsx` that are not the editor window (the other role, dev-only pages). */
export const MAIN_NOT_EDITOR = [
  './editor-main',
  './output-main',
  './spike/sv01',
  './design-ref/design-ref-main',
  './live/soak-probes',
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
  // navigator.gpu, navigator?.gpu, navigator['gpu'], 'gpu' in navigator
  [
    'navigator.gpu',
    /\bnavigator\s*\??\.\s*gpu\b|\bnavigator\s*(?:\?\.)?\[\s*(['"`])gpu\1\s*\]|(['"`])gpu\2\s+in\s+(?:globalThis\.|window\.|self\.)?navigator\b/g,
  ],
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
/** The command that accepts new hits: only with a decision (its number names docs/decisions/<NN>-*.md). */
export const ACCEPT_WITH_DECISION =
  'X1_UPDATE_BASELINE=all X1_BASELINE_DECISION=<00NN> npx vitest run apps/desktop/src/renderer/src/host/x1-boundary.test.ts';
/** Baseline key format: 2 = C1-C4 keyed per imported name (RX1). Growth is checked from this format on. */
export const BASELINE_FORMAT = 2;

/** One hit; C5 hits carry the per-file count of their kind. */
export type X1Hit = { rule: X1Rule; key: string; detail: string; count?: number };

export type X1Baseline = Record<ListRule, { leak: string[]; misplaced: string[] }> & {
  C5: { leak: Record<string, number>; misplaced: Record<string, number> };
  /** Accepted growth: `<rule> <key>` -> the decision number (`docs/decisions/<NN>-*.md`). */
  _growth?: Record<string, string>;
};

const FIX: Record<X1Rule, string> = {
  C1: 'move the neutral data / function to packages/features (decision 0030 §2) and import it from there, or reach the renderer through a protocol message (host/protocol.ts); keep renderer code in the renderer',
  C2: 'use a DTO type from packages/features or a protocol-owned DTO instead of the renderer type (decision 0030 §4 C2)',
  C3: 'read the neutral data from packages/features (decision 0030 §2), or move the shared type to src/shared; main / shared / preload / utility never import a renderer package or a renderer/src file',
  C4: 'protocol additions are plain DTOs: declare the type in host/protocol.ts or host/protocol/** (or shared/**, packages/{scene,timeline,params,features}) with no GPU identifiers or format strings, and let the renderer type `satisfies` it (decision 0030 §4 C4)',
  C5: 'refer to the renderer by catalogue feature / param / slot id, tag shader text with its language ({language, text}) in a protocol DTO, or keep the code in the renderer (decision 0030 §4 C5)',
  C6: 'move the neutral part out of the renderer directory (to packages/features or a neutral module), or send a protocol message (host/protocol.ts); keep renderer code in the renderer',
};

const WHAT: Record<X1Rule, string> = {
  C1: 'the editor value graph value-imports a renderer package',
  C2: 'a file of the editor value graph imports a renderer package type (`import type`, also through a local re-export)',
  C3: 'main / shared / preload / utility imports a renderer package or a renderer/src file',
  C4: 'the protocol imports a type from outside the neutral modules (also through a re-export in src/shared)',
  C5: "editor-visible code names a GPU / WGSL / 'WebGPU' identifier",
  C6: 'the editor value graph reaches a renderer-directory file',
};

function backendOf(spec: string): string | null {
  return BACKEND_PACKAGES.find((p) => spec === p || spec.startsWith(`${p}/`)) ?? null;
}

function isProtocolFile(inRenderer: string): boolean {
  return inRenderer === 'host/protocol.ts' || inRenderer.startsWith('host/protocol/');
}

function protocolPackage(spec: string): boolean {
  return PROTOCOL_PACKAGES.some((p) => spec === p || spec.startsWith(`${p}/`));
}

/** A re-export origin: `spec` = a package specifier or the absolute path of the declaring file. */
type Origin = { spec: string; name: string; via: string };

/**
 * Where `name` exported by `file` comes from, following `export ... from`, `export *` and
 * `import ...; export { ... }` (M3). A name the file declares itself is its own origin. Types
 * wrapped in a local declaration (`export type G = Backend`) are not followed (docs/tech-debt.md).
 */
function originsOf(io: GraphIo, file: string, name: string, seen = new Set<string>()): Origin[] {
  const id = `${file}#${name}`;
  if (seen.has(id) || seen.size > 500) return [];
  seen.add(id);
  const text = io.read(file);
  if (name !== '*' && declaresExport(text, name)) return [{ spec: file, name, via: file }];
  const out: Origin[] = [];
  const follow = (edge: ImportEdge, n: string) => {
    if (!edge.spec.startsWith('.')) out.push({ spec: edge.spec, name: n, via: file });
    else {
      const t = resolveLocal(io, file, edge.spec);
      if (t) out.push(...originsOf(io, t, n, seen));
    }
  };
  for (const e of importEdgesOf(text))
    if (e.reexport)
      for (const n of e.names)
        if (name === '*' || n.as === name) follow(e, n.name);
        else if (n.as === '*') follow(e, name); // `export * from`: may provide `name`
  for (const [as, src] of localReexportsOf(text))
    if (name === '*' || as === name) follow(src.edge, src.name);
  return out;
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
  const pkgOf = (spec: string) =>
    spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]!;

  // The editor window: editor-main.tsx plus the static part of main.tsx (both windows load it).
  const walks: ImportGraph[] = [walkImportGraph(io, io.join(rendererSrc, 'editor-main.tsx'))];
  const mainEntry = io.join(rendererSrc, 'main.tsx');
  if (io.exists(mainEntry))
    walks.push(
      walkImportGraph(io, mainEntry, {
        skipDynamic: (s) => (MAIN_NOT_EDITOR as readonly string[]).includes(s),
      }),
    );
  const editorFiles = new Set(walks.flatMap((w) => [...w.files]));
  const chain = (f: string) => walks.find((w) => w.files.has(f))!.chain(f, desktopSrc);

  for (const f of editorFiles) {
    for (const e of importEdgesOf(io.read(f))) {
      const pkg = backendOf(e.spec);
      if (pkg) {
        for (const n of e.names) {
          const key = `${rel(f)} -> ${pkg} {${n.name}}`;
          if (e.type) add('C2', key, `${key} (import type '${e.spec}')`);
          else add('C1', key, `${key} ('${e.spec}' via ${chain(f)})`);
        }
        continue;
      }
      // a type import of a local file outside the value graph: follow its re-exports (M3)
      const target = e.type ? resolveLocal(io, f, e.spec) : null;
      if (!target || editorFiles.has(target)) continue;
      for (const n of e.names)
        for (const o of originsOf(io, target, n.name)) {
          const b = backendOf(o.spec);
          if (!b) continue;
          const key = `${rel(f)} -> ${b} {${o.name}}`;
          add(
            'C2',
            key,
            `${key} (import type '${e.spec}', re-exported from '${o.spec}' by ${rel(o.via)})`,
          );
        }
    }
    const inRenderer = inRendererOf(f);
    if (RENDERER_PATHS.some((p) => (p.endsWith('/') ? inRenderer.startsWith(p) : inRenderer === p)))
      add('C6', rel(f), `${rel(f)} (via ${chain(f)})`);
  }

  for (const dir of C3_DIRS)
    for (const f of sourceFilesUnder(io, io.join(desktopSrc, dir)))
      for (const e of importEdgesOf(io.read(f))) {
        const pkg = backendOf(e.spec);
        const local = pkg ? null : resolveLocal(io, f, e.spec);
        const to = pkg ?? (local && rel(local).startsWith('renderer/') ? rel(local) : null);
        if (!to) continue;
        for (const n of e.names) {
          const key = `${rel(f)} -> ${to} {${n.name}}`;
          add('C3', key, `${key} (${e.type ? 'import type ' : ''}'${e.spec}')`);
        }
      }

  // C4: host/protocol.ts (+ host/protocol/**) imports (value and type) only neutral modules
  const protocolEntry = io.join(rendererSrc, 'host', 'protocol.ts');
  const protocolFiles = [
    ...(io.exists(protocolEntry) ? [protocolEntry] : []),
    ...sourceFilesUnder(io, io.join(rendererSrc, 'host', 'protocol')),
  ];
  const neutralFile = (t: string) =>
    rel(t).startsWith('shared/') || isProtocolFile(inRendererOf(t));
  const addC4 = (f: string, to: string, name: string, why: string) => {
    const key = `${rel(f)} -> ${to} {${name}}`;
    add('C4', key, `${key} (${why})`);
  };
  for (const f of protocolFiles)
    for (const e of importEdgesOf(io.read(f))) {
      if (!e.spec.startsWith('.')) {
        if (protocolPackage(e.spec)) continue;
        for (const n of e.names) addC4(f, pkgOf(e.spec), n.name, `'${e.spec}'`);
        continue;
      }
      const target = resolveLocal(io, f, e.spec);
      if (target && isProtocolFile(inRendererOf(target))) continue; // checked as a protocol file
      if (target && neutralFile(target)) {
        // src/shared is neutral, a re-export through it is not (M3)
        for (const n of e.names)
          for (const o of originsOf(io, target, n.name)) {
            const local = io.isAbsolute(o.spec);
            if (local ? neutralFile(o.spec) : protocolPackage(o.spec)) continue;
            const to = local ? rel(o.spec) : pkgOf(o.spec);
            addC4(f, to, o.name, `'${e.spec}' re-exports it from ${rel(o.via)}`);
          }
        continue;
      }
      const to = target ? rel(target) : e.spec;
      for (const n of e.names) addC4(f, to, n.name, `'${e.spec}'`);
    }

  // C5: per-file counts of GPU identifiers / navigator.gpu / wgsl / 'WebGPU' (comments stripped).
  // Files the editor graph reaches count whatever their name (a `*.test.ts` the app imports is code).
  const c5Files = new Set<string>([...editorFiles, ...protocolFiles]);
  for (const dir of C5_DIRS)
    for (const f of sourceFilesUnder(io, io.join(desktopSrc, dir))) c5Files.add(f);
  for (const p of C5_PACKAGES)
    for (const f of sourceFilesUnder(io, io.join(repoRoot, 'packages', p, 'src'))) c5Files.add(f);
  for (const f of c5Files) {
    const text = withoutTargetDeclarations(rel(f), stripComments(io.read(f)));
    for (const [kind, re] of C5_KINDS) {
      const n = text.match(re)?.length ?? 0;
      if (n > 0) add('C5', `${rel(f)} [${kind}]`, `${rel(f)} [${kind}]`, n);
    }
  }

  return hits.sort((a, b) => (a.rule + a.key < b.rule + b.key ? -1 : 1));
}

/** `host/` sources in neither RENDERER_PATHS nor HOST_NON_RENDERER (failure lines with the fix). */
export function unclassifiedHostFiles(io: GraphIo, desktopSrc: string): string[] {
  const rendererSrc = io.join(desktopSrc, 'renderer', 'src');
  const known = [...RENDERER_PATHS, ...HOST_NON_RENDERER].filter((p) => p.startsWith('host/'));
  return sourceFilesUnder(io, io.join(rendererSrc, 'host'))
    .map((f) => io.relative(rendererSrc, f).split('\\').join('/'))
    .filter((f) => !known.some((p) => (p.endsWith('/') ? f.startsWith(p) : f === p)))
    .sort()
    .map(
      (f) =>
        `X1: renderer/src/${f} is not classified. Fix: add it to RENDERER_PATHS in host/x1-boundary.ts when it holds renderer code (GPU objects, passes, the render host; C6 then keeps the editor from reaching it), else to HOST_NON_RENDERER.`,
    );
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
 * reclassify by hand) and raises C5 counts, recording each under `_growth` with `decision` (the
 * number of the docs/decisions entry that accepts it; required). `_growth` keeps the records whose
 * entry is still in the baseline.
 */
export function updateX1Baseline(
  hits: X1Hit[],
  baseline: X1Baseline,
  mode: 'shrink' | 'all',
  decision?: string,
): X1Baseline {
  if (mode === 'all' && !decision)
    throw new Error(
      `X1_UPDATE_BASELINE=all accepts new hits only with a decision: write docs/decisions/<00NN>-<slug>.md, then ${ACCEPT_WITH_DECISION}`,
    );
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
  const present = new Set(baselineItems(next).keys());
  const growth: Record<string, string> = {};
  for (const [item, d] of Object.entries(baseline._growth ?? {}))
    if (present.has(item)) growth[item] = d;
  if (mode === 'all') for (const item of baselineGrowth(baseline, next)) growth[item] = decision!;
  next._growth = sortKeys(growth);
  return next;
}

/** Every baseline entry as `<rule> <key>` -> count (list rules: 1). */
function baselineItems(b: X1Baseline): Map<string, number> {
  const out = new Map<string, number>();
  for (const rule of X1_RULES) {
    if (rule === 'C5') {
      const c5 = b.C5 ?? { leak: {}, misplaced: {} };
      for (const [k, n] of Object.entries({ ...c5.leak, ...c5.misplaced })) out.set(`C5 ${k}`, n);
      continue;
    }
    const r = b[rule] ?? { leak: [], misplaced: [] };
    for (const k of [...r.leak, ...r.misplaced]) out.set(`${rule} ${k}`, 1);
  }
  return out;
}

/** Entries of `next` that `prev` lacks, and C5 keys whose count rose (`<rule> <key>`). */
export function baselineGrowth(prev: X1Baseline, next: X1Baseline): string[] {
  const before = baselineItems(prev);
  return [...baselineItems(next)]
    .filter(([item, n]) => n > (before.get(item) ?? 0))
    .map(([item]) => item)
    .sort();
}

/**
 * Failure lines for growth from `prev` to `next` that `next._growth` does not record with an
 * existing decision (M1: the baseline only shrinks unless a decision accepts an entry).
 */
export function unrecordedGrowth(
  prev: X1Baseline,
  next: X1Baseline,
  decisionExists: (id: string) => boolean,
): string[] {
  return baselineGrowth(prev, next)
    .filter((item) => {
      const d = next._growth?.[item];
      return !d || !decisionExists(d);
    })
    .map((item) => {
      const d = next._growth?.[item];
      const why = d
        ? `its _growth decision ${d} has no docs/decisions/${d}-*.md`
        : 'no decision recorded';
      return `X1 baseline grew: ${item} (${why}). Fix: remove the new coupling (the rule's fix in docs/architecture.md "Renderer neutrality") and restore the baseline (${REGENERATE}); to accept it, write docs/decisions/<00NN>-<slug>.md and run ${ACCEPT_WITH_DECISION}, never edit the baseline by hand.`;
    });
}

function sortKeys<T>(r: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(r).sort(([a], [b]) => (a < b ? -1 : 1)));
}
