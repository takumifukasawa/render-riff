import { createFrameFormatError, type FrameFormatErrorCode } from './errors';

/** Small typed readers over parsed JSON. Unknown keys are ignored (forward compatibility). */
export type Fields = {
  readonly obj: Record<string, unknown>;
  readonly path: string;
  readonly code: FrameFormatErrorCode;
};

export function createFields(value: unknown, path: string, code: FrameFormatErrorCode): Fields {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw createFrameFormatError(code, `${path} must be an object`);
  }
  return { obj: value as Record<string, unknown>, path, code };
}

export function fieldsFail(f: Fields, key: string, what: string): never {
  throw createFrameFormatError(f.code, `${f.path}.${key} ${what}`);
}

export function fieldsHas(f: Fields, key: string): boolean {
  return f.obj[key] !== undefined;
}

export function fieldsNumber(f: Fields, key: string): number {
  const v = f.obj[key];
  if (typeof v !== 'number' || !Number.isFinite(v)) fieldsFail(f, key, 'must be a finite number');
  return v;
}

export function fieldsUint(f: Fields, key: string): number {
  const v = fieldsNumber(f, key);
  if (!Number.isSafeInteger(v) || v < 0) fieldsFail(f, key, 'must be a non-negative safe integer');
  return v;
}

export function fieldsString(f: Fields, key: string): string {
  const v = f.obj[key];
  if (typeof v !== 'string') fieldsFail(f, key, 'must be a string');
  return v;
}

export function fieldsBool(f: Fields, key: string): boolean {
  const v = f.obj[key];
  if (typeof v !== 'boolean') fieldsFail(f, key, 'must be a boolean');
  return v;
}

export function fieldsObject(f: Fields, key: string): Fields {
  return createFields(f.obj[key], `${f.path}.${key}`, f.code);
}

export function fieldsArray(f: Fields, key: string): unknown[] {
  const v = f.obj[key];
  if (!Array.isArray(v)) fieldsFail(f, key, 'must be an array');
  return v;
}

export function fieldsOptionalString(f: Fields, key: string): string | undefined {
  return fieldsHas(f, key) ? fieldsString(f, key) : undefined;
}

export function fieldsOptionalNumber(f: Fields, key: string): number | undefined {
  return fieldsHas(f, key) ? fieldsNumber(f, key) : undefined;
}

export function parseJson(bytes: Uint8Array, code: FrameFormatErrorCode): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch (e) {
    throw createFrameFormatError(code, `invalid UTF-8 JSON (${(e as Error).message})`);
  }
}

/** Drops `undefined` members so decoded objects compare equal to their inputs. */
export function compact<T extends object>(obj: T): T {
  for (const k of Object.keys(obj) as (keyof T)[]) if (obj[k] === undefined) delete obj[k];
  return obj;
}
