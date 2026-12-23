/**
 * The output window's params methods of the external API (F5-8, shared/api/methods-params.ts):
 * `params.list` / `params.set` over the registries the iPhone remote and MIDI resolve against (the
 * engine service's `apiParams()`: host post, the stage-3 view's while open, triggers / panic; the
 * first registry with an id wins, like the remote's `resolve`). `params.set` accepts only
 * `midi: true` params (`isMidiBindable`, the remote's check), writes as `'live'` and then runs the
 * trigger poll MIDI and the remote use, so a bool trigger set to true fires once. Params that do
 * what an `output` command does are refused like that command (0021 G); MIDI and the remote keep them.
 */
import {
  getParamNormalized,
  heldParam,
  isMidiBindable,
  isScalar,
  listParams,
  liveParamValue,
  resolveParam,
  setParamAny,
  setParamNormalized,
  type ParamDecl,
  type ParamRegistry,
  type ParamValue,
  type ResolvedParam,
} from '@render-riff/params';
import type {
  ApiParamInfo,
  ApiParamValue,
  ParamsListResult,
  ParamsSetResult,
} from '../../../../shared/api/methods-params';
import { API_REFUSED_OUTPUT } from '../../../../shared/api/methods-commands';
import { createApiError } from '../../../../shared/api/protocol';
import { registerApiHandler, type ApiHandlerRegistry } from '../registry';

/** What the handlers read (null: the engine service is not up). */
export type ParamsApiSources = () => {
  /** In lookup order (an id found in an earlier registry hides a later one). */
  registries: readonly ParamRegistry[];
  /** The trigger poll MIDI and the remote run after their writes. */
  poll: () => void;
} | null;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function sources(src: ParamsApiSources) {
  const s = src();
  if (!s) throw createApiError('noOutput', 'the output has no engine service yet');
  return s;
}

const copy = (v: ParamValue): ApiParamValue => (Array.isArray(v) ? [...v] : v);

function rangeOf(d: ParamDecl): { min: number | null; max: number | null } {
  if (d.type === 'bool' || d.type === 'enum') return { min: null, max: null };
  if (d.type === 'color') return { min: 0, max: d.max ?? 1 };
  return { min: d.min ?? null, max: d.max ?? null };
}

function infoOf(id: string, namespace: string, r: Omit<ResolvedParam, 'decl'>, d: ParamDecl) {
  const n = isScalar(d) ? getParamNormalized(r.set, r.param) : NaN;
  const info: ApiParamInfo = {
    id,
    namespace,
    type: d.type,
    label: d.label,
    ...rangeOf(d),
    options: d.type === 'enum' ? [...d.options] : null,
    value: copy(r.set.vals[r.param]!),
    base: copy(liveParamValue(r.set, r.param)),
    normalized: Number.isFinite(n) ? n : null,
    bindable: isMidiBindable(d),
    held: heldParam(r.set, r.param) !== undefined,
  };
  return info;
}

export function listParamsApi(src: ParamsApiSources, params: unknown): ParamsListResult {
  const p = params ?? {};
  if (!isRecord(p)) throw createApiError('invalid', 'params.list takes an object');
  const bindable = p['bindable'];
  const ns = p['namespace'];
  if (bindable !== undefined && typeof bindable !== 'boolean')
    throw createApiError('invalid', 'bindable must be a boolean', { path: ['bindable'] });
  if (ns !== undefined && typeof ns !== 'string')
    throw createApiError('invalid', 'namespace must be a string', { path: ['namespace'] });
  const seen = new Set<string>();
  const out: ApiParamInfo[] = [];
  for (const reg of sources(src).registries)
    for (const e of listParams(reg)) {
      if (seen.has(e.id)) continue;
      seen.add(e.id);
      if (bindable === true && !isMidiBindable(e.decl)) continue;
      if (bindable === false && isMidiBindable(e.decl)) continue;
      if (ns !== undefined && e.namespace !== ns && !e.namespace.startsWith(`${ns}.`)) continue;
      out.push(infoOf(e.id, e.namespace, { set: e.set, param: e.decl.id }, e.decl));
    }
  return { params: out };
}

function resolveIn(regs: readonly ParamRegistry[], id: string): ResolvedParam | null {
  for (const r of regs) {
    const hit = resolveParam(r, id);
    if (hit) return hit;
  }
  return null;
}

/**
 * Bindable params that change the live output like a command with the `output` effect (panic,
 * `play.standalone`): refused from the API as the command is (0021 G). A new param of that kind
 * goes here.
 */
const OUTPUT_PARAMS: ReadonlySet<string> = new Set(['panic.mode', 'play.standalone']);

export function setParamApi(src: ParamsApiSources, params: unknown): ParamsSetResult {
  if (!isRecord(params) || typeof params['id'] !== 'string')
    throw createApiError('invalid', 'params.set takes {id, value | normalized}', { path: ['id'] });
  const id = params['id'];
  const hasValue = params['value'] !== undefined;
  const norm = params['normalized'];
  if (hasValue === (norm !== undefined))
    throw createApiError('invalid', 'params.set takes exactly one of value / normalized');
  const s = sources(src);
  const r = resolveIn(s.registries, id);
  if (!r) throw createApiError('invalid', `unknown param ${id}`, { path: ['id'] });
  if (!isMidiBindable(r.decl))
    throw createApiError(
      'invalid',
      `${id} is not midi: true (only bindable params are written from outside)`,
      { path: ['id'] },
    );
  // the declared id, not the asked one: a second id (alias) must not get around it
  if (OUTPUT_PARAMS.has(`${r.set.id}.${r.param}`))
    throw createApiError('disabled', `${id}: ${API_REFUSED_OUTPUT}`, {
      reason: API_REFUSED_OUTPUT,
    });
  if (hasValue) {
    try {
      setParamAny(r.set, r.param, params['value'] as ParamValue, false, 'live');
    } catch (e) {
      throw createApiError('invalid', e instanceof Error ? e.message : String(e), {
        path: ['value'],
      });
    }
  } else if (
    typeof norm !== 'number' ||
    !Number.isFinite(norm) ||
    norm < 0 ||
    norm > 1 ||
    !setParamNormalized(r.set, r.param, norm, 'live')
  )
    throw createApiError('invalid', `normalized must be 0..1 for a scalar param with a range`, {
      path: ['normalized'],
    });
  s.poll();
  return {
    id,
    value: copy(r.set.vals[r.param]!),
    base: copy(liveParamValue(r.set, r.param)),
    held: heldParam(r.set, r.param) !== undefined,
  };
}

export function registerOutputParamsHandlers(
  api: ApiHandlerRegistry,
  src: ParamsApiSources,
): (() => void)[] {
  return [
    registerApiHandler(api, 'params.list', (p) => listParamsApi(src, p)),
    registerApiHandler(api, 'params.set', (p) => setParamApi(src, p)),
  ];
}
