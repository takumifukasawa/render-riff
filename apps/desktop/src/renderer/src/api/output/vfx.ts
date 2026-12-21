/**
 * G1c: the output window's `vfx.*` handlers (catalogue: shared/api/methods-vfx.ts) over the
 * effect documents (`stage3/vfx/vfx-docs.ts`). Shape checks here; the effect checks, the writes
 * and the lane rebuilds in the documents.
 */
import {
  VFX_APPLY_MAX_LABEL,
  VFX_APPLY_MAX_OPS,
  type VfxApplyApiResult,
  type VfxCheckResult,
  type VfxGetResult,
  type VfxListResult,
} from '../../../../shared/api/methods-vfx';
import { createApiError } from '../../../../shared/api/protocol';
import { BUILTIN_EFFECTS, vfxBlocksInfo, type VfxBlocksInfo } from '@render-riff/vfx';
import type { DocOp } from '@render-riff/timeline';
import { canUndoDoc } from '@render-riff/timeline';
import {
  applyVfxOps,
  checkVfxOps,
  createVfxDoc,
  loadVfxDocs,
  readVfxDoc,
  type VfxDocs,
} from '../../stage3/vfx/vfx-docs';
import { registerApiHandler, type ApiHandlerRegistry } from '../registry';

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
    if (kind !== 'set' && kind !== 'insert' && kind !== 'remove')
      throw bad('op must be "set", "insert" or "remove"', ['ops', i, 'op']);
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
    if (kind !== 'remove' && !('value' in o))
      throw bad(`${kind} needs a value`, ['ops', i, 'value']);
    return o as unknown as DocOp;
  });
}

async function known(docs: VfxDocs, name: string): Promise<void> {
  await loadVfxDocs(docs);
  if (!docs.files.has(name) && BUILTIN_EFFECTS.has(name)) await readVfxDoc(docs, name);
}

export async function vfxList(docs: VfxDocs): Promise<VfxListResult> {
  await loadVfxDocs(docs);
  const names = new Set([...docs.files.keys(), ...BUILTIN_EFFECTS.keys()]);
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

export async function vfxGet(docs: VfxDocs, params: unknown): Promise<VfxGetResult> {
  const name = nameOf(params);
  await known(docs, name);
  const d = docs.files.get(name);
  if (!d)
    throw bad(
      `no effect "${name}" (vfx/${name}.vfx.json); vfx.list shows ${[...docs.files.keys()].join(', ') || 'none'}`,
      ['name'],
    );
  const lanes = docs.deps.lanesOf(name);
  if (!d.history) return { name, status: 'bad', problems: [...d.problems], lanes, canUndo: false };
  return { name, status: 'ok', effect: d.history.doc, lanes, canUndo: canUndoDoc(d.history) };
}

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
    throw bad('from must be a built-in effect name', ['from']);
  return createVfxDoc(docs, name, from as string | undefined);
}

/** Registers `vfx.list / get / create / apply / check / blocks`. Returns unregister. */
export function registerOutputVfxHandlers(
  api: ApiHandlerRegistry,
  src: OutputVfxSources,
): () => void {
  let blocks: VfxBlocksInfo | null = null;
  const offs = [
    registerApiHandler(api, 'vfx.list', () => vfxList(docsOf(src))),
    registerApiHandler(api, 'vfx.get', (p) => vfxGet(docsOf(src), p)),
    registerApiHandler(api, 'vfx.create', (p) => vfxCreate(docsOf(src), p)),
    registerApiHandler(api, 'vfx.apply', (p) => vfxApply(docsOf(src), p)),
    registerApiHandler(api, 'vfx.check', (p) => vfxCheck(docsOf(src), p)),
    registerApiHandler(api, 'vfx.blocks', () => (blocks ??= vfxBlocksInfo())),
  ];
  return () => {
    for (const off of offs) off();
  };
}
