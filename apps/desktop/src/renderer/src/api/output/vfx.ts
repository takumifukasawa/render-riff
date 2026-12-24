/**
 * G1c: the output window's `vfx.*` handlers (catalogue: shared/api/methods-vfx.ts) over the
 * effect documents (`stage3/vfx/vfx-docs.ts`). Shape checks here; the effect checks, the writes
 * and the lane rebuilds in the documents. G3-1b: the editor's `vfx.call` runs the same functions
 * (`runVfxCall`).
 */
import {
  VFX_APPLY_MAX_LABEL,
  VFX_APPLY_MAX_OPS,
  type VfxApplyApiResult,
  type VfxCheckResult,
  type VfxGetResult,
  type VfxListResult,
  type VfxSampleResult,
  type VfxStepApiResult,
} from '../../../../shared/api/methods-vfx';
import { createApiError, toApiErrorBody } from '../../../../shared/api/protocol';
import type { VfxCallReply } from '../../host/protocol';
import {
  PROJECT_SEEDED_EFFECT_IDS,
  VALUE_STAGES,
  lastLocalWriter,
  stackWriters,
  vfxBlocksInfo,
  type CustomModules,
  type VfxBlocksInfo,
} from '@render-riff/vfx';
import type { DocOp } from '@render-riff/timeline';
import { canRedoDoc, canUndoDoc } from '@render-riff/timeline';
import {
  applyVfxOps,
  checkVfxOps,
  createVfxDoc,
  loadVfxDocs,
  readVfxDoc,
  redoVfxDoc,
  shownVfxDoc,
  undoVfxDoc,
  vfxDocModuleInfos,
  type VfxDocs,
} from '../../stage3/vfx/vfx-docs';
import { registerApiHandler, type ApiHandlerRegistry } from 'app-mcp-bridge/window';

export type OutputVfxSources = () => VfxDocs | null;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const bad = (message: string, path: (string | number)[]) =>
  createApiError('invalid', message, { path });

function docsOf(src: OutputVfxSources): VfxDocs {
  const d = src();
  if (!d) throw createApiError('noOutput', 'the effect files are not available yet');
  return d;
}

function nameOf(p: unknown): string {
  const name = isRecord(p) ? p['name'] : undefined;
  if (typeof name !== 'string' || name === '') throw bad('expected {name}', ['name']);
  return name;
}

/** The ops of a `vfx.apply` / `vfx.check` call; throws `invalid` + `data.path`. */
export function parseVfxOps(raw: unknown): DocOp[] {
  if (!Array.isArray(raw) || raw.length === 0) throw bad('ops must be a non-empty array', ['ops']);
  if (raw.length > VFX_APPLY_MAX_OPS)
    throw bad(`at most ${VFX_APPLY_MAX_OPS} ops per call (got ${raw.length})`, ['ops']);
  return raw.map((o: unknown, i): DocOp => {
    if (!isRecord(o)) throw bad('an op must be an object {op, path, ...}', ['ops', i]);
    const kind = o['op'];
    if (kind !== 'set' && kind !== 'insert' && kind !== 'remove' && kind !== 'test')
      throw bad('op must be "set", "insert", "remove" or "test"', ['ops', i, 'op']);
    const path = o['path'];
    if (
      !Array.isArray(path) ||
      path.length === 0 ||
      !path.every((k) => typeof k === 'string' || (Number.isInteger(k) && (k as number) >= 0))
    )
      throw bad('path must be a non-empty list of ids (strings) and indices (integers >= 0)', [
        'ops',
        i,
        'path',
      ]);
    if (kind !== 'remove' && kind !== 'test' && !('value' in o))
      throw bad(`${kind} needs a value`, ['ops', i, 'value']);
    return o as unknown as DocOp;
  });
}

async function known(docs: VfxDocs, name: string): Promise<void> {
  await loadVfxDocs(docs);
  if (!docs.files.has(name) && PROJECT_SEEDED_EFFECT_IDS.includes(name))
    await readVfxDoc(docs, name);
}

export async function vfxList(docs: VfxDocs): Promise<VfxListResult> {
  await loadVfxDocs(docs);
  const names = new Set([...docs.files.keys(), ...PROJECT_SEEDED_EFFECT_IDS]);
  return {
    snapshot: docs.rev,
    effects: [...names].sort().map((name) => {
      const d = docs.files.get(name);
      const lanes = docs.deps.lanesOf(name);
      if (!d) return { name, status: 'builtin', lanes };
      if (!d.history) return { name, status: 'bad', lanes, problems: [...d.problems] };
      return { name, status: 'ok', lanes };
    }),
  };
}

/**
 * VX1: per initialize / update module, the float locals a `{bind}` of it can read there, by the
 * engine's own rule (`stackWriters` + `lastLocalWriter`), in the order they are written.
 */
export function readableLocals(effect: unknown, modules: CustomModules): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (!isRecord(effect)) return out;
  for (const stage of VALUE_STAGES) {
    const list = effect[stage];
    if (!Array.isArray(list)) continue;
    const writers = stackWriters(list, stage, modules);
    writers.forEach((w, i) => {
      const earlier = writers.slice(0, i);
      const names = new Set(earlier.flatMap((e) => (e.outputs ?? []).map((o) => o.name)));
      const floats = [...names].filter((name) => {
        const found = lastLocalWriter(earlier, name);
        return found.kind === 'found' && found.output.type === 'float';
      });
      if (floats.length > 0) out[w.id] = floats;
    });
  }
  return out;
}

export async function vfxGet(docs: VfxDocs, params: unknown): Promise<VfxGetResult> {
  const name = nameOf(params);
  await known(docs, name);
  const d = docs.files.get(name);
  if (!d)
    throw bad(
      `no effect "${name}" (vfx/${name}.vfx.json); vfx.list shows ${[...docs.files.keys()].join(', ') || 'none'}`,
      ['name'],
    );
  const base = {
    name,
    problems: [...d.problems],
    lanes: docs.deps.lanesOf(name),
    ...(d.build ? { build: { ...d.build, errors: [...d.build.errors] } } : {}),
    modules: vfxDocModuleInfos(d),
  };
  const h = d.history;
  if (!h) return { ...base, status: 'bad', canUndo: false, canRedo: false };
  const canUndo = canUndoDoc(h);
  const canRedo = canRedoDoc(h);
  const effect = shownVfxDoc(h);
  return {
    ...base,
    status: 'ok',
    effect,
    locals: readableLocals(effect, d.modules),
    canUndo,
    canRedo,
    ...(canUndo ? { undoLabel: h.undo.at(-1)!.label } : {}),
    ...(canRedo ? { redoLabel: h.redo.at(-1)!.label } : {}),
  };
}

/** `vfx.undo` / `vfx.redo`: nothing to move is refused (`invalid`, vfx.get canUndo / canRedo). */
async function vfxStep(
  docs: VfxDocs,
  params: unknown,
  dir: 'undo' | 'redo',
): Promise<VfxStepApiResult> {
  const name = nameOf(params);
  await known(docs, name);
  const r = await (dir === 'undo' ? undoVfxDoc : redoVfxDoc)(docs, name);
  if (!r)
    throw bad(
      `nothing to ${dir} in effect "${name}" (vfx.get can${dir === 'undo' ? 'Undo' : 'Redo'} is false)`,
      ['name'],
    );
  return r;
}

export const vfxUndo = (docs: VfxDocs, params: unknown) => vfxStep(docs, params, 'undo');
export const vfxRedo = (docs: VfxDocs, params: unknown) => vfxStep(docs, params, 'redo');

export async function vfxApply(docs: VfxDocs, params: unknown): Promise<VfxApplyApiResult> {
  const name = nameOf(params);
  const p = params as Record<string, unknown>;
  const ops = parseVfxOps(p['ops']);
  const label = p['label'];
  if (
    label !== undefined &&
    (typeof label !== 'string' || label.trim() === '' || label.length > VFX_APPLY_MAX_LABEL)
  )
    throw bad(`label must be a non-empty string of at most ${VFX_APPLY_MAX_LABEL} characters`, [
      'label',
    ]);
  await known(docs, name);
  return applyVfxOps(docs, name, ops, typeof label === 'string' ? label : undefined);
}

export async function vfxCheck(docs: VfxDocs, params: unknown): Promise<VfxCheckResult> {
  const name = nameOf(params);
  const ops = parseVfxOps((params as Record<string, unknown>)['ops']);
  await known(docs, name);
  const r = await checkVfxOps(docs, name, ops);
  return { ok: r.ok, errors: r.errors, warnings: r.warnings };
}

export async function vfxCreate(
  docs: VfxDocs,
  params: unknown,
): Promise<{ name: string; effect: unknown }> {
  const name = nameOf(params);
  const from = (params as Record<string, unknown>)['from'];
  if (from !== undefined && (typeof from !== 'string' || from === ''))
    throw bad('from must be an effect name (a project effect or a built-in)', ['from']);
  return createVfxDoc(docs, name, from as string | undefined);
}

/** VX3b: the value table of an entity's lane (stage3/vfx/lane-sample.ts). */
export async function vfxSample(docs: VfxDocs, params: unknown): Promise<VfxSampleResult> {
  const p = isRecord(params) ? params : {};
  const entity = p['entity'];
  if (typeof entity !== 'string' || entity === '')
    throw bad('expected {entity}: the id of a scene entity (vfx.list lanes)', ['entity']);
  for (const k of ['reselect', 'wait'])
    if (p[k] !== undefined && typeof p[k] !== 'boolean') throw bad(`${k} must be a boolean`, [k]);
  if (!docs.deps.sample) throw createApiError('noOutput', 'no particles run in this window');
  return docs.deps.sample({
    entity,
    reselect: p['reselect'] === true,
    wait: p['wait'] !== false,
  });
}

let blocksInfo: VfxBlocksInfo | null = null;

/** The `vfx.*` methods by short name (`vfx.call` and the API handlers run the same functions). */
const VFX_METHODS: Readonly<Record<string, (docs: VfxDocs, params: unknown) => Promise<unknown>>> =
  {
    list: (docs) => vfxList(docs),
    get: vfxGet,
    create: vfxCreate,
    apply: vfxApply,
    undo: vfxUndo,
    redo: vfxRedo,
    check: vfxCheck,
    sample: vfxSample,
    blocks: async () => (blocksInfo ??= vfxBlocksInfo()),
  };

/**
 * G3-1b: the editor's `vfx.call` engine request: method `method` (`get`, `apply`, ...) with the
 * API's params; never throws, an API error comes back as data (`{ok: false, error}`).
 */
export async function runVfxCall(
  src: OutputVfxSources,
  method: string,
  params: unknown,
): Promise<VfxCallReply> {
  try {
    const fn = Object.hasOwn(VFX_METHODS, method) ? VFX_METHODS[method] : undefined;
    if (!fn)
      throw bad(`unknown vfx method "${method}" (${Object.keys(VFX_METHODS).join(', ')})`, [
        'method',
      ]);
    return { ok: true, result: (await fn(docsOf(src), params ?? {})) as never };
  } catch (e) {
    return { ok: false, error: toApiErrorBody(e) };
  }
}

/** Registers `vfx.list / get / create / apply / undo / redo / check / sample / blocks`. Returns unregister. */
export function registerOutputVfxHandlers(
  api: ApiHandlerRegistry,
  src: OutputVfxSources,
): () => void {
  const offs = Object.entries(VFX_METHODS).map(([m, fn]) =>
    registerApiHandler(api, `vfx.${m}`, (p) => fn(docsOf(src), p)),
  );
  return () => {
    for (const off of offs) off();
  };
}
