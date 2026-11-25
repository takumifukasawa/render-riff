/** Runtime validation of renderer-supplied IPC payloads (the renderer is not trusted). */

/** Max shader / sketch text accepted over IPC, in UTF-8 bytes. */
export const MAX_CODE_BYTES = 256 * 1024;
const MAX_NAME_LEN = 256;
const SKETCH_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function utf8Length(s: string): number {
  return new TextEncoder().encode(s).length;
}

/** Throws a descriptive Error if `text` is not a string within the size limit. */
export function assertCode(text: unknown, what: string): asserts text is string {
  if (typeof text !== 'string') throw new Error(`${what} must be a string`);
  if (utf8Length(text) > MAX_CODE_BYTES) {
    throw new Error(`${what} too large (limit ${String(MAX_CODE_BYTES)} bytes)`);
  }
}

export function assertSketchName(name: unknown): asserts name is string {
  if (typeof name !== 'string' || !SKETCH_NAME_RE.test(name)) {
    throw new Error('invalid sketch name');
  }
}

export function assertShortString(v: unknown, what: string): asserts v is string {
  if (typeof v !== 'string' || v.length === 0 || v.length > MAX_NAME_LEN) {
    throw new Error(`${what} must be a non-empty string up to ${String(MAX_NAME_LEN)} chars`);
  }
}

/** Throws a clear error for anything but a well-formed compile request within limits. */
export function assertCompileRequest(v: unknown): void {
  if (typeof v !== 'object' || v === null) throw new Error('invalid compile request');
  const o = v as Record<string, unknown>;
  assertShortString(o['sketchPath'], 'sketchPath');
  assertShortString(o['fragmentId'], 'fragmentId');
  assertCode(o['code'], 'code');
  if (typeof o['revision'] !== 'number' || !Number.isSafeInteger(o['revision'])) {
    throw new Error('revision must be an integer');
  }
}

export function assertSketchSave(name: unknown, text: unknown): void {
  assertSketchName(name);
  assertCode(text, 'sketch text');
}

/**
 * Is this IPC sender frame the app's own page? `devUrl` is ELECTRON_RENDERER_URL (dev server);
 * `rendererFileUrl` is the file:// URL of the packaged renderer index.html.
 */
export function isTrustedSenderUrl(
  senderUrl: string,
  opts: { devUrl?: string | undefined; rendererFileUrl: string },
): boolean {
  let u: URL;
  try {
    u = new URL(senderUrl);
  } catch {
    return false;
  }
  if (opts.devUrl) {
    try {
      return u.origin === new URL(opts.devUrl).origin && u.origin !== 'null';
    } catch {
      return false;
    }
  }
  if (u.protocol !== 'file:') return false;
  const expected = new URL(opts.rendererFileUrl);
  return u.pathname === expected.pathname;
}
