/** Runtime validation of renderer-supplied IPC payloads (the renderer is not trusted). */
import {
  RECORDING_FILE_RE,
  RECORDING_MAX_SECONDS_LIMIT,
  STREAM_SETTINGS_LIMITS as LIM,
  type CaptureStreamSettings,
  type CaptureTarget,
} from './capture';

/** Max shader / sketch text accepted over IPC, in UTF-8 bytes. */
export const MAX_CODE_BYTES = 256 * 1024;
/**
 * Most files of one watched folder that are followed (a bound on memory, far above what a scene
 * uses: `materials/` 17 + 17, `post/` 34). Files over it are named once in the log and not reported.
 */
export const MAX_FOLDER_FILES = 256;
const MAX_NAME_LEN = 256;
const SKETCH_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SKETCH_FILE_RE = /^[A-Za-z0-9_-]{1,64}\.(glsl|cube|vfx\.json|material\.json|post\.json)$/;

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

/** Optional sketch file name (`<name>.glsl`, a `.cube` LUT (T409) or a `vfx/<id>.vfx.json` effect (G0d) or a `materials/<id>.material.json` (M2b) or a `post/<id>.post.json` (G5P3)); undefined = the default `acceleration.glsl`. */
export function assertSketchFile(file: unknown): asserts file is string | undefined {
  if (file !== undefined && (typeof file !== 'string' || !SKETCH_FILE_RE.test(file))) {
    throw new Error('invalid sketch file');
  }
}

/** `sketch:load` payload: name, optional file, optional first-load text (T309). */
export function assertSketchLoad(name: unknown, file: unknown, fallback: unknown): void {
  assertSketchName(name);
  assertSketchFile(file);
  if (fallback !== undefined) assertCode(fallback, 'sketch default text');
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

export function assertSketchSave(name: unknown, text: unknown, file?: unknown): void {
  assertSketchName(name);
  assertCode(text, 'sketch text');
  assertSketchFile(file);
}

/** `sketch:replace` payload (G5P4): a named file, its new text, the text it must have now. */
export function assertSketchReplace(
  name: unknown,
  file: unknown,
  text: unknown,
  expected: unknown,
): void {
  assertSketchSave(name, text, file);
  if (file === undefined) throw new Error('invalid sketch file');
  if (expected !== null) assertCode(expected, 'expected sketch text');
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

const HOST_RE = /^[A-Za-z0-9._%:-]{1,253}$/;

function isPort(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 65535;
}

/** Validates a capture target and returns a fresh object with only the known fields. */
export function assertCaptureTarget(v: unknown): CaptureTarget {
  const bad = (why: string) => new Error(`invalid capture target: ${why}`);
  if (typeof v !== 'object' || v === null) throw bad('not an object');
  const o = v as Record<string, unknown>;
  switch (o['kind']) {
    case 'auto':
      return { kind: 'auto' };
    case 'wifi':
      return { kind: 'wifi' };
    case 'tcp': {
      const host = o['host'];
      if (typeof host !== 'string' || !HOST_RE.test(host)) throw bad('host');
      if (!isPort(o['port'])) throw bad('port');
      return { kind: 'tcp', host, port: o['port'] };
    }
    case 'usb': {
      const id = o['deviceId'];
      if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0) throw bad('deviceId');
      if (o['port'] === undefined) return { kind: 'usb', deviceId: id };
      if (!isPort(o['port'])) throw bad('port');
      return { kind: 'usb', deviceId: id, port: o['port'] };
    }
    default:
      throw bad('kind');
  }
}

/** A recording file name (no directory part). */
export function assertRecordingFile(v: unknown): string {
  if (typeof v !== 'string' || !RECORDING_FILE_RE.test(v)) {
    throw new Error('invalid recording file name');
  }
  return v;
}

/** Optional recording length limit in seconds, (0, RECORDING_MAX_SECONDS_LIMIT]. */
export function assertMaxSeconds(v: unknown): number | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== 'number' || !(v > 0) || v > RECORDING_MAX_SECONDS_LIMIT) {
    throw new Error('invalid maxSeconds');
  }
  return v;
}

export function assertFrameIndex(v: unknown): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw new Error('invalid index');
  return v;
}

/** Validates `{ rgb: { width, height, quality }, fps }` and returns a fresh object. */
export function assertStreamSettings(v: unknown): CaptureStreamSettings {
  const bad = (why: string) => new Error(`invalid stream settings: ${why}`);
  if (typeof v !== 'object' || v === null) throw bad('not an object');
  const o = v as Record<string, unknown>;
  const rgb = o['rgb'];
  if (typeof rgb !== 'object' || rgb === null) throw bad('rgb');
  const r = rgb as Record<string, unknown>;
  const int = (x: unknown, lo: number, hi: number): x is number =>
    typeof x === 'number' && Number.isInteger(x) && x >= lo && x <= hi;
  const num = (x: unknown, lo: number, hi: number): x is number =>
    typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi;
  if (!int(r['width'], LIM.width.min, LIM.width.max)) throw bad('rgb.width');
  if (!int(r['height'], LIM.height.min, LIM.height.max)) throw bad('rgb.height');
  if (!num(r['quality'], LIM.quality.min, LIM.quality.max)) throw bad('rgb.quality');
  if (!num(o['fps'], LIM.fps.min, LIM.fps.max)) throw bad('fps');
  return {
    rgb: { width: r['width'], height: r['height'], quality: r['quality'] },
    fps: o['fps'],
  };
}
