import { FrameFormatError, type FrameFormatErrorCode } from './errors';

/** Small typed readers over parsed JSON. Unknown keys are ignored (forward compatibility). */
export class Fields {
  constructor(
    private readonly obj: Record<string, unknown>,
    private readonly path: string,
    private readonly code: FrameFormatErrorCode,
  ) {}

  static of(value: unknown, path: string, code: FrameFormatErrorCode): Fields {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new FrameFormatError(code, `${path} must be an object`);
    }
    return new Fields(value as Record<string, unknown>, path, code);
  }

  fail(key: string, what: string): never {
    throw new FrameFormatError(this.code, `${this.path}.${key} ${what}`);
  }

  has(key: string): boolean {
    return this.obj[key] !== undefined;
  }

  number(key: string): number {
    const v = this.obj[key];
    if (typeof v !== 'number' || !Number.isFinite(v)) this.fail(key, 'must be a finite number');
    return v;
  }

  uint(key: string): number {
    const v = this.number(key);
    if (!Number.isSafeInteger(v) || v < 0) this.fail(key, 'must be a non-negative safe integer');
    return v;
  }

  string(key: string): string {
    const v = this.obj[key];
    if (typeof v !== 'string') this.fail(key, 'must be a string');
    return v;
  }

  bool(key: string): boolean {
    const v = this.obj[key];
    if (typeof v !== 'boolean') this.fail(key, 'must be a boolean');
    return v;
  }

  object(key: string): Fields {
    return Fields.of(this.obj[key], `${this.path}.${key}`, this.code);
  }

  array(key: string): unknown[] {
    const v = this.obj[key];
    if (!Array.isArray(v)) this.fail(key, 'must be an array');
    return v;
  }

  optionalString(key: string): string | undefined {
    return this.has(key) ? this.string(key) : undefined;
  }

  optionalNumber(key: string): number | undefined {
    return this.has(key) ? this.number(key) : undefined;
  }
}

export function parseJson(bytes: Uint8Array, code: FrameFormatErrorCode): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch (e) {
    throw new FrameFormatError(code, `invalid UTF-8 JSON (${(e as Error).message})`);
  }
}

/** Drops `undefined` members so decoded objects compare equal to their inputs. */
export function compact<T extends object>(obj: T): T {
  for (const k of Object.keys(obj) as (keyof T)[]) if (obj[k] === undefined) delete obj[k];
  return obj;
}
