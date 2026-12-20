/** Small value checks shared by the validation (validate.ts) and the core types (core.ts). */

/** Longest entity id / name / source / type id. */
export const MAX_SCENE_ID_LEN = 128;
export const MAX_SCENE_NAME_LEN = 256;

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v) as unknown;
  return proto === Object.prototype || proto === null;
}

/** Plain JSON (objects, arrays, finite numbers, strings, booleans, null), at most 32 levels deep. */
export function isJson(v: unknown, depth = 0): boolean {
  if (depth > 32) return false;
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return true;
  if (typeof v === 'number') return Number.isFinite(v);
  if (Array.isArray(v)) return v.every((x) => isJson(x, depth + 1));
  if (isPlainObject(v)) return Object.values(v).every((x) => isJson(x, depth + 1));
  return false;
}

export const finiteTuple = (v: unknown, n: number): boolean =>
  Array.isArray(v) && v.length === n && v.every((x) => typeof x === 'number' && Number.isFinite(x));

/** Ids that would address Object.prototype when used as a key of a plain map (RV01). */
export const RESERVED_IDS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

export const isId = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= MAX_SCENE_ID_LEN && !RESERVED_IDS.has(v);

/** A literal finite number or `{ param: <id> }` (an `Animatable<number>`). */
export function isAnimatableNumber(v: unknown): boolean {
  if (typeof v === 'number') return Number.isFinite(v);
  return isPlainObject(v) && Object.keys(v).length === 1 && isId(v['param']);
}

/** `enabled` absent or a boolean (absent = on). */
export const optionalBool = (v: Record<string, unknown>, key: string): boolean =>
  !(key in v) || typeof v[key] === 'boolean';
