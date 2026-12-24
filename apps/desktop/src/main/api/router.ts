/**
 * The routing table of the external API (decision 0021 A1): every public method has a target
 * (`main` or the role of a window, from the app's catalogue). Window methods go over IPC
 * (window-bridge.ts); main methods run the handler registered here. The method list of the hello
 * (name + schema hash) comes from the same table. It works without the endpoint: main itself can
 * call `routeApiCall` (S1b). Plain Node, no Electron.
 */
import { createHash } from 'node:crypto';
import {
  API_MAIN_TARGET,
  API_METHOD_EFFECTS,
  createApiError,
  methodTable,
  type ApiHello,
  type ApiMethodEffect,
  type ApiMethodSpec,
} from '../../shared/api/contract';
import type { ApiAppIdentity } from './identity';

export type MainApiHandler = (params: unknown) => unknown;

/**
 * F5-8 (decision 0021 D / G for methods): the method effects main refuses from the API, like the
 * commands' effect policy. Default: none.
 */
export type ApiMethodPolicy = { readonly refuse: readonly ApiMethodEffect[] };

export const DEFAULT_API_METHOD_POLICY: ApiMethodPolicy = { refuse: [] };

/**
 * The app's `env.refuse` variable = `writesProject,live,file,external` (any of them): the effects
 * to refuse (unknown names ignored).
 */
export function apiMethodPolicyFromEnv(
  app: Pick<ApiAppIdentity, 'env'>,
  env: Readonly<Record<string, string | undefined>>,
): ApiMethodPolicy {
  const names = (env[app.env.refuse] ?? '').split(',').map((n) => n.trim());
  return { refuse: API_METHOD_EFFECTS.filter((e) => names.includes(e)) };
}

/** The `disabled` reason of a refused method. */
export type MethodRefusalText = (method: string, effect: ApiMethodEffect) => string;

const DEFAULT_REFUSAL_TEXT: MethodRefusalText = (method, effect) =>
  `refused from the API by the method policy: ${method} has effect ${effect}`;

/**
 * Why the policy refuses `spec` (the `disabled` reason), else null. A `dynamic` method declares its
 * worst case, so it is refused as a whole.
 */
export function methodRefusal(
  spec: ApiMethodSpec,
  policy: ApiMethodPolicy,
  text: MethodRefusalText = DEFAULT_REFUSAL_TEXT,
): string | null {
  const hit = spec.traits.effects?.find((e) => policy.refuse.includes(e));
  return hit === undefined ? null : text(spec.name, hit);
}

/** `Role`: the app's window roles (the method targets besides `main`). */
export type ApiRouterDeps<Role extends string> = {
  methods: readonly ApiMethodSpec<Role | typeof API_MAIN_TARGET>[];
  /** Default `DEFAULT_API_METHOD_POLICY` (nothing refused). */
  policy?: ApiMethodPolicy;
  /** The app's wording of a refusal (default: a plain one). */
  refusalText?: MethodRefusalText;
  callWindow: (role: Role, method: string, params: unknown, timeoutMs?: number) => Promise<unknown>;
};

export type ApiRouter<Role extends string> = {
  readonly table: ReadonlyMap<string, ApiMethodSpec<Role | typeof API_MAIN_TARGET>>;
  readonly main: Map<string, MainApiHandler>;
  readonly callWindow: ApiRouterDeps<Role>['callWindow'];
  readonly policy: ApiMethodPolicy;
  readonly refusalText: MethodRefusalText;
};

export function createApiRouter<Role extends string>(deps: ApiRouterDeps<Role>): ApiRouter<Role> {
  return {
    table: methodTable(deps.methods),
    main: new Map(),
    callWindow: deps.callWindow,
    policy: deps.policy ?? DEFAULT_API_METHOD_POLICY,
    refusalText: deps.refusalText ?? DEFAULT_REFUSAL_TEXT,
  };
}

/** Register the handler of a `target: 'main'` method of the catalogue. */
export function registerMainApiHandler<Role extends string>(
  r: ApiRouter<Role>,
  name: string,
  fn: MainApiHandler,
): void {
  const spec = r.table.get(name);
  if (!spec) throw new Error(`API method ${name} is not in the catalogue`);
  if (spec.target !== API_MAIN_TARGET)
    throw new Error(`API method ${name} is routed to ${spec.target}`);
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
export async function routeApiCall<Role extends string>(
  r: ApiRouter<Role>,
  method: string,
  params: unknown,
): Promise<unknown> {
  const spec = r.table.get(method);
  if (!spec) throw createApiError('unknownMethod', `unknown method ${method}`);
  const extra = unknownParamKey(spec, params);
  if (extra !== null) throw createApiError('invalid', `unknown param ${extra}`, { path: [extra] });
  const refused = methodRefusal(spec, r.policy, r.refusalText);
  if (refused !== null) throw createApiError('disabled', refused, { reason: refused });
  if (spec.target === API_MAIN_TARGET) {
    const fn = r.main.get(method);
    if (!fn) throw createApiError('unknownMethod', `method ${method} has no handler in main`);
    return fn(params);
  }
  return r.callWindow(spec.target as Role, method, params, spec.timeoutMs);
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

/** Hash of a method's params / result schemas (what the hello lists). */
export function schemaHash(spec: ApiMethodSpec): string {
  return createHash('sha256')
    .update(stableJson({ params: spec.params, result: spec.result }))
    .digest('hex')
    .slice(0, 16);
}

/** The hello's method list. */
export function methodList<Role extends string>(
  r: ApiRouter<Role>,
): { name: string; hash: string }[] {
  return [...r.table.values()].map((m) => ({ name: m.name, hash: schemaHash(m) }));
}

/** The hello's answer (the session sends it once the token matched). */
export function helloOf<Role extends string, Name extends string, Mode extends string>(
  r: ApiRouter<Role>,
  app: { name: Name; version: string; mode: Mode; apiVersion: number },
): ApiHello<Name, Mode> {
  return {
    app: { name: app.name, version: app.version, mode: app.mode },
    apiVersion: app.apiVersion,
    methods: methodList(r),
  };
}
