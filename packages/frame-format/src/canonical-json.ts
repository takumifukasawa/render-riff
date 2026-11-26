/**
 * Canonical JSON: the exact text both the TS and the Swift encoders write, so that the same
 * input gives byte-identical messages (checked by the golden fixtures).
 *
 * - Object keys sorted by UTF-16 code units (JS default sort), recursively. `undefined` members are omitted.
 * - No whitespace. Arrays keep their order.
 * - Numbers: finite only, formatted like ECMAScript `Number.prototype.toString` (shortest round-trip;
 *   `-0` -> `0`; exponent form below 1e-6 and from 1e21). Strings: escaped like `JSON.stringify`.
 */
export function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(value)) throw new TypeError(`canonicalJson: non-finite number ${value}`);
      return JSON.stringify(value);
    case 'string':
      return JSON.stringify(value);
    case 'object': {
      if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
      const obj = value as Record<string, unknown>;
      const parts: string[] = [];
      for (const key of Object.keys(obj).sort()) {
        const v = obj[key];
        if (v === undefined) continue;
        parts.push(`${JSON.stringify(key)}:${canonicalJson(v)}`);
      }
      return `{${parts.join(',')}}`;
    }
    default:
      throw new TypeError(`canonicalJson: unsupported type ${typeof value}`);
  }
}
