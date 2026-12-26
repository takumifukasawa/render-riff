/**
 * M4S (plan f4-m4-materials.md S4, S5, V2, V3, V8, V9): the pipelines of the output window that
 * draw an SDF map file with the `surface()` of a material's GLSL file: one per (map, shader) the
 * drawn scene uses, however many objects and materials share it.
 *
 * A pair is made of the texts the two files run now (sdf-maps.ts, material-files.ts: each compiled
 * by itself first), so it is built once both are usable and again when either changes; a text that
 * fails by itself never gets here. Builds run one after the other and swap in at a frame boundary:
 * an edit of a map file with many pairs does not stop the frame. A pair that fails keeps its last
 * good pipeline and says so in the file the error is in (sdf-pair-errors.ts); until its first
 * success the object is drawn with the map file's own pipeline (render-graph `standard/sdf.ts`,
 * which also draws every shadow and does nothing at all during the panic bypass).
 *
 * At most `MAX_SDF_MATERIAL_PAIRS`; more get no pipeline of their own, with one diagnostic. A pair
 * nothing uses is given up after `PAIR_KEEP_MS`, so a script that switches back and forth, or a
 * material on its way, does not build it again. After a device loss both files are built again on
 * the new device, then the pairs.
 * Plain data + functions.
 */
import { buildSdfMaterialPipeline, createUserFragment } from '@render-riff/render-graph/standard';
import type { UserFragment } from '@render-riff/render-graph/standard';
import {
  materialIdOf,
  MATERIALS_DIR,
  primaryComponent,
  SDF_MAP_SKETCH,
  soundDeclaration,
  type MaterialDeclaration,
  type Scene,
} from '@render-riff/scene';
import type { CompileRequest, CompileResponse } from '../../../shared/compiler-protocol';
import { pairedCode, sdfMaterialFragmentId } from '../../../shared/shader-variant';
import type { EditorDiagnostic } from '../editor/diagnostics';
import { materialFunctionId, sdfMapFunctionId } from '../functions/function-table';
import type { MeshMaterialSource } from '../stage3/scene/mesh-material-source';
import type { SdfPairSource } from '../stage3/scene/sdf-pair-source';
import { backoff } from './file-slots';
import type { DrawnScene } from './material-drawn';
import { readsTextures } from './material-variant';
import {
  NO_PAIR_ERRORS,
  pairCompileErrors,
  pairGpuErrors,
  pairHostError,
  type PairErrors,
  type PairSource,
} from './sdf-pair-errors';

export const MAX_SDF_MATERIAL_PAIRS = 32;
/** An unused pair keeps its pipeline this long. */
export const PAIR_KEEP_MS = 5000;

export type SdfPairsDeps = {
  device: () => GPUDevice | null;
  acquire: () => Promise<GPUDevice>;
  compile: (req: CompileRequest) => Promise<CompileResponse>;
  /** The text the map file / the material's GLSL file runs on `device` (undefined: none does). */
  mapText: (map: string, device: GPUDevice) => string | undefined;
  shaderText: (shader: string, device: GPUDevice) => string | undefined;
  /** What `source` (a pair) says about function `id` now. */
  onDiagnostics: (source: string, id: string, list: readonly EditorDiagnostic[]) => void;
  /** The pair with this fragment id was given up. */
  onReleased?: (fragmentId: string) => void;
  now?: () => number;
};

export type SdfPair = {
  readonly map: string;
  readonly shader: string;
  /** `sdfMaterial:<map>:<material>`: the compile request's id, and the source of its diagnostics. */
  readonly fragmentId: string;
  readonly fragment: UserFragment;
  /** The last scan that saw it, and since when none does (null: used). */
  seen: number;
  unusedAt: number | null;
  /** What the latest build was made of (null: build it). */
  tried: { mapText: string; shaderText: string; device: GPUDevice } | null;
  /** The revision of the build under way (null: none). */
  building: number | null;
  /** Not before then: the compiler host was down. */
  retryAt: number;
  failures: number;
  /** What each compiled revision declares, until it draws. */
  readonly compiled: Map<number, MaterialDeclaration | null>;
  live: { readonly revision: number; readonly declaration: MaterialDeclaration | null } | null;
  errors: PairErrors;
};

export type SdfPairs = {
  readonly d: SdfPairsDeps;
  /** Map file -> GLSL file -> pair. */
  readonly byMap: Map<string, Map<string, SdfPair>>;
  size: number;
  scans: number;
  sceneRevision: number;
  materialRevision: number;
  /** Used pairs without room: the function id the diagnostic is on, and what it says. */
  over: { id: string; message: string } | null;
  /** Of every build of every pair, so a target's requests never go back. */
  buildRevision: number;
  /** Pipelines handed to the GPU to build since the start. */
  builds: number;
  revision: number;
  disposed: boolean;
  readonly source: SdfPairSource;
};

export function createSdfPairs(d: SdfPairsDeps): SdfPairs {
  const pairOf = (map: string, shader: string) => self.byMap.get(map)?.get(shader);
  const self: SdfPairs = {
    d,
    byMap: new Map(),
    size: 0,
    scans: 0,
    sceneRevision: -1,
    materialRevision: -1,
    over: null,
    buildRevision: 0,
    builds: 0,
    revision: 0,
    disposed: false,
    source: {
      revision: () => self.revision,
      live: (map, shader) => pairOf(map, shader)?.live ?? null,
      pipeline: (map, shader, device) => pairOf(map, shader)?.fragment.current(device) ?? null,
    },
  };
  return self;
}

const nowMs = (self: SdfPairs) => (self.d.now ?? Date.now)();

function* pairsOf(self: SdfPairs): Generator<SdfPair> {
  for (const by of self.byMap.values()) yield* by.values();
}

function addPair(self: SdfPairs, map: string, shader: string): void {
  const names = (id: string) => id.slice(id.indexOf('.') + 1);
  const fragmentId = sdfMaterialFragmentId(
    names(sdfMapFunctionId(map)),
    names(materialFunctionId(shader)),
  );
  const pair: SdfPair = {
    map,
    shader,
    fragmentId,
    fragment: createUserFragment({
      label: `sdf ${map} + ${shader}`,
      device: self.d.device,
      acquire: self.d.acquire,
      build: (device, module) => {
        self.builds++;
        return buildSdfMaterialPipeline(device, module);
      },
    }),
    seen: self.scans,
    unusedAt: null,
    tried: null,
    building: null,
    retryAt: 0,
    failures: 0,
    compiled: new Map(),
    live: null,
    errors: NO_PAIR_ERRORS,
  };
  let by = self.byMap.get(map);
  if (!by) self.byMap.set(map, (by = new Map()));
  by.set(shader, pair);
  self.size++;
}

function releasePair(self: SdfPairs, p: SdfPair): void {
  sayErrors(self, p, NO_PAIR_ERRORS);
  p.building = null;
  p.fragment.dispose();
  const by = self.byMap.get(p.map)!;
  by.delete(p.shader);
  if (by.size === 0) self.byMap.delete(p.map);
  self.size--;
  self.revision++;
  self.d.onReleased?.(p.fragmentId);
}

/** `errors` is what the pair says from now on; an unused one says nothing. */
function sayErrors(self: SdfPairs, p: SdfPair, errors: PairErrors): void {
  p.errors = errors;
  const { map, shader } = p.unusedAt === null ? errors : NO_PAIR_ERRORS;
  self.d.onDiagnostics(p.fragmentId, sdfMapFunctionId(p.map), map);
  self.d.onDiagnostics(p.fragmentId, materialFunctionId(p.shader), shader);
}

/** Which pairs the drawn scene uses. An object that is off counts: switching it on needs no build. */
function scan(self: SdfPairs, view: DrawnScene, materials: MeshMaterialSource): void {
  self.scans++;
  const missing: [map: string, shader: string][] = [];
  const see = ({ entities }: Scene) => {
    for (const e of entities) {
      const c = primaryComponent(e);
      if (c?.type !== 'sdf') continue;
      const map = String(c.data['map']);
      const id = materialIdOf('sdf', c.data);
      const shader = id === undefined ? null : materials.of(id).shader;
      if (shader === null) continue;
      const pair = self.byMap.get(map)?.get(shader);
      if (pair) pair.seen = self.scans;
      else if (!missing.some((x) => x[0] === map && x[1] === shader)) missing.push([map, shader]);
    }
  };
  see(view.scene);
  see(view.runtime);
  for (const p of pairsOf(self)) {
    const used = p.seen === self.scans;
    if (used === (p.unusedAt === null)) continue;
    p.unusedAt = used ? null : nowMs(self);
    sayErrors(self, p, p.errors);
  }
  let over: SdfPairs['over'] = null;
  for (const [map, shader] of missing) {
    if (self.size >= MAX_SDF_MATERIAL_PAIRS) {
      const unused = [...pairsOf(self)].find((p) => p.unusedAt !== null);
      if (unused) releasePair(self, unused);
      else {
        over ??= {
          id: materialFunctionId(shader),
          message: `too many SDF map files with material shaders: ${map} is drawn without ${shader} (limit ${MAX_SDF_MATERIAL_PAIRS} pairs)`,
        };
        continue;
      }
    }
    addPair(self, map, shader);
  }
  sayOver(self, over);
}

const OVER = 'sdfMaterial limit';
function sayOver(self: SdfPairs, over: SdfPairs['over']): void {
  const before = self.over;
  if (before?.message === over?.message) return;
  self.over = over;
  if (before) self.d.onDiagnostics(OVER, before.id, []);
  if (!over) return;
  const path = `${MATERIALS_DIR}/${over.id.slice(over.id.indexOf('.') + 1)}.glsl`;
  self.d.onDiagnostics(OVER, over.id, [
    { path, stage: 'Host', message: over.message, range: null },
  ]);
}

/** Frame boundary: pipelines swap in, the pairs follow `view`, and the next build starts. */
export function frameSdfPairs(
  self: SdfPairs,
  view: DrawnScene,
  materials: MeshMaterialSource,
): void {
  if (self.disposed) return;
  for (const p of pairsOf(self)) {
    p.fragment.swap();
    const revision = p.fragment.revision();
    if (revision === null || p.live?.revision === revision) continue;
    p.live = { revision, declaration: p.compiled.get(revision) ?? null };
    for (const r of p.compiled.keys()) if (r <= revision) p.compiled.delete(r);
    self.revision++;
  }
  const materialRevision = materials.revision();
  if (view.revision !== self.sceneRevision || materialRevision !== self.materialRevision) {
    self.sceneRevision = view.revision;
    self.materialRevision = materialRevision;
    scan(self, view, materials);
  }
  let building: SdfPair | null = null;
  let next: SdfPair | null = null;
  for (const p of pairsOf(self)) {
    if (p.unusedAt !== null && nowMs(self) - p.unusedAt >= PAIR_KEEP_MS) releasePair(self, p);
    else if (p.building !== null) building = p;
    else if (!next && p.retryAt <= nowMs(self) && buildSource(self, p)) next = p;
  }
  // one at a time, but a build whose texts are old already is replaced at once
  if (building) next = buildSource(self, building) ? building : null;
  if (next) void build(self, next, buildSource(self, next)!);
}

/** What `p` is to be built of; null = nothing to do, or a file of it runs no text yet. */
function buildSource(self: SdfPairs, p: SdfPair): NonNullable<SdfPair['tried']> | null {
  const device = self.d.device();
  if (device === null || p.unusedAt !== null) return null;
  const mapText = self.d.mapText(p.map, device);
  const shaderText = self.d.shaderText(p.shader, device);
  if (mapText === undefined || shaderText === undefined) return null;
  const { tried } = p;
  const same =
    tried?.device === device && tried.mapText === mapText && tried.shaderText === shaderText;
  return same ? null : { mapText, shaderText, device };
}

const NO_TEXTURES_ON_SDF =
  'textures and vUv work on meshes only: SDF objects are not drawn with this shader';

async function build(self: SdfPairs, p: SdfPair, of: NonNullable<SdfPair['tried']>): Promise<void> {
  const revision = ++self.buildRevision;
  p.tried = of;
  p.building = revision;
  p.fragment.supersede(revision);
  const source: PairSource = { map: p.map, shader: p.shader, ...of };
  const ended = await run(self, p, source, revision).catch((e: unknown) => hostDown(source, e));
  // a newer build of the pair, or nobody needs it any more
  if (p.building !== revision || self.disposed) return;
  p.building = null;
  if (ended === 'stale') return;
  if (ended === 'device')
    p.tried = null; // built again on the new device
  else if ('down' in ended) {
    p.tried = null;
    p.retryAt = nowMs(self) + backoff(p.failures++);
    sayErrors(self, p, ended.down);
  } else {
    p.failures = 0;
    sayErrors(self, p, ended);
  }
}

const hostDown = (source: PairSource, e: unknown): { down: PairErrors } => ({
  down: pairHostError(
    source,
    'Host',
    `compiler host: ${e instanceof Error ? e.message : String(e)}`,
  ),
});

/** What is wrong with the pair (nothing: it draws), or why that is not known. */
async function run(
  self: SdfPairs,
  p: SdfPair,
  source: PairSource,
  revision: number,
): Promise<PairErrors | { down: PairErrors } | 'device' | 'stale'> {
  const device = self.d.device();
  const { result, hostError } = await self.d.compile({
    sketchPath: `${SDF_MAP_SKETCH}/${p.map}`,
    fragmentId: p.fragmentId,
    code: pairedCode(source.mapText, source.shaderText),
    revision,
  });
  if (p.building !== revision) return 'stale';
  if (!result) return hostDown(source, hostError ?? 'no result');
  const { wgsl, map, material } = result;
  if (wgsl === null || result.diagnostics.length > 0) {
    const errors = pairCompileErrors(source, result);
    // M4T: it runs on meshes, with the textures that an SDF pair does not have (M4X)
    return errors.map.length === 0 && readsTextures(source.shaderText)
      ? pairHostError(source, 'Validate', NO_TEXTURES_ON_SDF)
      : errors;
  }
  p.compiled.set(revision, material ? soundDeclaration(material).declaration : null);
  const r = await p.fragment.apply(wgsl, revision);
  if (r.status === 'applied') return NO_PAIR_ERRORS;
  p.compiled.delete(revision);
  if (r.status !== 'failed') return 'stale';
  return self.d.device() === device ? pairGpuErrors(source, r, { wgsl, map }) : 'device';
}

const usedPairs = (self: SdfPairs): SdfPair[] =>
  [...pairsOf(self)].filter((p) => p.unusedAt === null);

const isPending = (self: SdfPairs, p: SdfPair): boolean =>
  p.building !== null || (p.failures === 0 && buildSource(self, p) !== null);

/** The pairs in use whose build has not ended (one of `shader` only, when given), in words. */
export const pendingSdfPairs = (self: SdfPairs, shader?: string): string[] =>
  usedPairs(self)
    .filter((p) => (shader === undefined || p.shader === shader) && isPending(self, p))
    .map((p) => `${p.map} with ${p.shader}`);

/** The errors the pairs in use have in the text of `shader`. */
export const sdfPairErrors = (self: SdfPairs, shader: string): readonly EditorDiagnostic[] =>
  usedPairs(self).flatMap((p) => (p.shader === shader ? p.errors.shader : []));

/** Whether a compile with this fragment id is one of a pair in use. */
export const usesSdfPair = (self: SdfPairs, fragmentId: string): boolean =>
  usedPairs(self).some((p) => p.fragmentId === fragmentId);

/** The function ids of the materials the SDF objects are drawn with (Frame Debugger). */
export const functionsOfSdfPairs = (self: SdfPairs): string[] => [
  ...new Set(usedPairs(self).flatMap((p) => (p.live ? [materialFunctionId(p.shader)] : []))),
];

export type SdfPairsStats = {
  pairs: { map: string; shader: string; revision: number | null; used: boolean }[];
  builds: number;
  /** The one diagnostic about pairs over the limit. */
  over: string | null;
};

export const statsSdfPairs = (self: SdfPairs): SdfPairsStats => ({
  pairs: [...pairsOf(self)].map((p) => ({
    map: p.map,
    shader: p.shader,
    revision: p.live?.revision ?? null,
    used: p.unusedAt === null,
  })),
  builds: self.builds,
  over: self.over?.message ?? null,
});

export function disposeSdfPairs(self: SdfPairs): void {
  self.disposed = true;
  for (const p of pairsOf(self)) p.fragment.dispose();
  self.byMap.clear();
  self.size = 0;
}
