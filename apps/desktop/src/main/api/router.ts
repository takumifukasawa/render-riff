/**
 * The routing table of the external API (decision 0021 A1): every public method has a target
 * (`editor` | `output` | `main`, from the catalogue in shared/api/methods.ts). Window methods go
 * over IPC (window-bridge.ts); main methods run the handler registered here. The method list of
 * `rr.hello` (name + schema hash) comes from the same table. Plain Node, no Electron.
 */
import { createHash } from 'node:crypto';
import type { AppRole } from '../../shared/app-windows';
import { methodTable } from '../../shared/api/methods';
import {
  API_METHOD_EFFECTS,
  createApiError,
  type ApiMethodEffect,
  type ApiMethodSpec,
} from '../../shared/api/protocol';

export type MainApiHandler = (params: unknown) => unknown;

/**
 * F5-8 (decision 0021 D / G for methods): the method effects main refuses from the API, like the
 * commands' effect policy. Default: none (`modules.set` and other project-writing methods run).
 */
export type ApiMethodPolicy = { readonly refuse: readonly ApiMethodEffect[] };

export const DEFAULT_API_METHOD_POLICY: ApiMethodPolicy = { refuse: [] };

/**
 * `RENDER_RIFF_API_REFUSE=writesProject,live,file,external` (any of them): the effects to refuse
 * (unknown names ignored).
 */
export function apiMethodPolicyFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): ApiMethodPolicy {
  const names = (env['RENDER_RIFF_API_REFUSE'] ?? '').split(',').map((n) => n.trim());
  return { refuse: API_METHOD_EFFECTS.filter((e) => names.includes(e)) };
}

/**
 * Why the policy refuses `spec` (the `disabled` reason), else null. A `dynamic` method declares its
 * worst case, so it is refused as a whole.
 */
export function methodRefusal(spec: ApiMethodSpec, policy: ApiMethodPolicy): string | null {
  const hit = spec.traits.effects?.find((e) => policy.refuse.includes(e));
  return hit === undefined
    ? null
    : `refused from the API by the method policy (decision 0021 G): ${spec.name} has effect ${hit} (RENDER_RIFF_API_REFUSE)`;
}

export type ApiRouterDeps = {
  methods: readonly ApiMethodSpec[];
  /** Default `DEFAULT_API_METHOD_POLICY` (nothing refused). */
  policy?: ApiMethodPolicy;
  callWindow: (
    role: AppRole,
    method: string,
    params: unknown,
    timeoutMs?: number,
  ) => Promise<unknown>;
};

export type ApiRouter = {
  readonly table: ReadonlyMap<string, ApiMethodSpec>;
  readonly main: Map<string, MainApiHandler>;
  readonly callWindow: ApiRouterDeps['callWindow'];
  readonly policy: ApiMethodPolicy;
};

export function createApiRouter(deps: ApiRouterDeps): ApiRouter {
  return {
    table: methodTable(deps.methods),
    main: new Map(),
    callWindow: deps.callWindow,
    policy: deps.policy ?? DEFAULT_API_METHOD_POLICY,
  };
}

/** Register the handler of a `target: 'main'` method of the catalogue. */
export function registerMainApiHandler(r: ApiRouter, name: string, fn: MainApiHandler): void {
  const spec = r.table.get(name);
  if (!spec) throw new Error(`API method ${name} is not in the catalogue`);
  if (spec.target !== 'main') throw new Error(`API method ${name} is routed to ${spec.target}`);
  if (r.main.has(name)) throw new Error(`API method ${name} registered twice`);
  r.main.set(name, fn);
}

/**
 * The first key of `params` the method's schema does not list, when the schema says
 * `additionalProperties: false` (a typo like `afterseq` must not be a silent no-op).
 */
export function unknownParamKey(spec: ApiMethodSpec, params: unknown): string | null {
  const schema = spec.params as { additionalProperties?: unknown; properties?: unknown };
  if (schema.additionalProperties !== false) return null;
  if (typeof params !== 'object' || params === null || Array.isArray(params)) return null;
  const known =
    typeof schema.properties === 'object' && schema.properties !== null ? schema.properties : {};
  return Object.keys(params).find((k) => !Object.hasOwn(known, k)) ?? null;
}

/** Run one public method where its route says; rejects with ApiErrors. */
export async function routeApiCall(
  r: ApiRouter,
  method: string,
  params: unknown,
): Promise<unknown> {
  const spec = r.table.get(method);
  if (!spec) throw createApiError('unknownMethod', `unknown method ${method}`);
  const extra = unknownParamKey(spec, params);
  if (extra !== null) throw createApiError('invalid', `unknown param ${extra}`, { path: [extra] });
  const refused = methodRefusal(spec, r.policy);
  if (refused !== null) throw createApiError('disabled', refused, { reason: refused });
  if (spec.target === 'main') {
    const fn = r.main.get(method);
    if (!fn) throw createApiError('unknownMethod', `method ${method} has no handler in main`);
    return fn(params);
  }
  return r.callWindow(spec.target, method, params, spec.timeoutMs);
}

/** JSON with sorted object keys (stable across key order in the source). */
export function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .filter((k) => o[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

/** Hash of a method's params / result schemas (what `rr.hello` lists). */
export function schemaHash(spec: ApiMethodSpec): string {
  return createHash('sha256')
    .update(stableJson({ params: spec.params, result: spec.result }))
    .digest('hex')
    .slice(0, 16);
}

/** `rr.hello`'s method list. */
export function methodList(r: ApiRouter): { name: string; hash: string }[] {
  return [...r.table.values()].map((m) => ({ name: m.name, hash: schemaHash(m) }));
}
