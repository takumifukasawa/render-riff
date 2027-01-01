/**
 * IPC values as JSON for the browser dev version (`npm run dev:web`): Vite's dev socket carries
 * JSON text, Electron's IPC carries structured clones. `undefined`, bytes and the numbers JSON has
 * no form for are tagged; anything else a clone could carry but JSON cannot (Map, Date, ...) throws
 * rather than arriving as something different.
 */
const TAG = '$rr';

const toBase64 = (b: Uint8Array): string => {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};
const fromBase64 = (t: string): Uint8Array => Uint8Array.from(atob(t), (c) => c.charCodeAt(0));

export function encodeIpc(v: unknown): unknown {
  if (v === undefined) return { [TAG]: 'undefined' };
  if (typeof v === 'number' && (!Number.isFinite(v) || Object.is(v, -0)))
    return { [TAG]: 'number', v: Object.is(v, -0) ? '-0' : String(v) };
  if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
    return v;
  if (Array.isArray(v)) return v.map(encodeIpc);
  if (v instanceof Uint8Array) return { [TAG]: 'bytes', v: toBase64(v) };
  if (v instanceof ArrayBuffer) return { [TAG]: 'buffer', v: toBase64(new Uint8Array(v)) };
  if (typeof v === 'object') {
    const proto: unknown = Object.getPrototypeOf(v);
    // a plain object of another realm (the output iframe, a test environment) is plain too
    if (proto === null || Object.getPrototypeOf(proto) === null) {
      const o: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) o[k] = encodeIpc(x);
      return TAG in v ? { [TAG]: 'object', v: o } : o;
    }
  }
  throw new Error(`web dev IPC cannot carry a ${Object.prototype.toString.call(v)}`);
}

function decodeFields(v: object): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) o[k] = decodeIpc(x);
  return o;
}

export function decodeIpc(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(decodeIpc);
  if (typeof v !== 'object' || v === null) return v;
  const t = v as Record<string, unknown>;
  switch (t[TAG]) {
    case 'undefined':
      return undefined;
    case 'number':
      return Number(t['v']);
    case 'bytes':
      return fromBase64(t['v'] as string);
    case 'buffer':
      return fromBase64(t['v'] as string).buffer;
    case 'object':
      return decodeFields(t['v'] as object);
    default:
      return decodeFields(v);
  }
}
