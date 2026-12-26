/**
 * F6-6: reading the exported folder (`export.json` and the files it lists) relative to the page.
 * The fields past F6-2's `ExportJson` (`resolution`, `limits`, `functionFiles`, `scripts`) are
 * optional here until the exporter (F6-8) writes them; absent = the defaults below.
 */
import { EXPORT_MANIFEST_FILE, type ExportJson } from '../../desktop/src/shared/export/manifest';
import {
  DEFAULT_RENDER_RESOLUTION,
  isRenderResolutionPreset,
  type RenderResolutionPreset,
} from '../../desktop/src/renderer/src/host/render-resolution';

import { chooseFallback } from './fallback-media';

export type PlayerManifest = {
  /** The scene's name: the file is `scenes/<scene>.scene.json`. */
  scene: string;
  files: ExportJson['files'];
  /** `render.resolution` at export time. */
  resolution: RenderResolutionPreset;
  /** GPU limits the scene needs (computed at export: buffer sizes, never machine info). */
  limits: Record<string, number>;
  /** The project's function file map (function id -> `<sketch>/<file>`). */
  functionFiles: Record<string, string>;
  /** Project-relative `scripts/**\/*.ts` the export wrote as `.js` (F6-5). */
  scripts: string[];
  /** F6-10: the user's fallback media name (shown when WebGPU is missing), or null. */
  fallback: string | null;
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const numbers = (v: unknown): Record<string, number> =>
  isRecord(v)
    ? Object.fromEntries(
        Object.entries(v).filter((e): e is [string, number] => typeof e[1] === 'number'),
      )
    : {};

const strings = (v: unknown): Record<string, string> =>
  isRecord(v)
    ? Object.fromEntries(
        Object.entries(v).filter((e): e is [string, string] => typeof e[1] === 'string'),
      )
    : {};

export function parsePlayerManifest(
  raw: unknown,
): { ok: true; manifest: PlayerManifest } | { ok: false; reason: string } {
  if (!isRecord(raw) || raw['format'] !== 'render-riff.export')
    return { ok: false, reason: `${EXPORT_MANIFEST_FILE} is not a render-riff export` };
  if (typeof raw['scene'] !== 'string' || raw['scene'] === '')
    return { ok: false, reason: `${EXPORT_MANIFEST_FILE} names no scene` };
  const files = Array.isArray(raw['files'])
    ? (raw['files'] as unknown[]).filter(
        (f): f is ExportJson['files'][number] => isRecord(f) && typeof f['path'] === 'string',
      )
    : [];
  const res = raw['resolution'];
  return {
    ok: true,
    manifest: {
      scene: raw['scene'],
      files,
      resolution: isRenderResolutionPreset(res) ? res : DEFAULT_RENDER_RESOLUTION,
      limits: numbers(raw['limits']),
      functionFiles: strings(raw['functionFiles']),
      scripts: Array.isArray(raw['scripts'])
        ? (raw['scripts'] as unknown[]).filter((s): s is string => typeof s === 'string')
        : [],
      fallback: chooseFallback(raw['fallback'])?.path ?? null,
    },
  };
}

/**
 * The exported folder, relative to the page: the page's own. The dev server's page may name another
 * (`?export=<folder>/`); a published one may not: the scripts of that folder would run in it.
 */
export const exportBase = (query: URLSearchParams, dev: boolean): string =>
  (dev ? query.get('export') : null) ?? './';

/** The URL of a folder-relative path (each segment encoded) under `base` (ends with `/`). */
export function folderUrl(base: string, path: string): string {
  return `${base}${path.split('/').map(encodeURIComponent).join('/')}`;
}

/** A file of the folder could not be read (`status` absent: the request itself failed). */
export type FolderFetchError = Error & { path: string; status?: number };

export const isFolderFetchError = (e: unknown): e is FolderFetchError =>
  e instanceof Error && typeof (e as Partial<FolderFetchError>).path === 'string';

export type FetchLike = (url: string) => Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

/** Reads `path` of the folder; throws a `FolderFetchError` naming the path. */
async function fetchFolderFile<T>(
  base: string,
  path: string,
  f: FetchLike,
  body: (r: Awaited<ReturnType<FetchLike>>) => Promise<T>,
): Promise<T> {
  const fail = (status?: number): FolderFetchError =>
    Object.assign(new Error(`cannot read ${path}${status ? ` (HTTP ${status})` : ''}`), {
      path,
      ...(status ? { status } : {}),
    });
  let r: Awaited<ReturnType<FetchLike>>;
  try {
    r = await f(folderUrl(base, path));
  } catch {
    throw fail();
  }
  if (!r.ok) throw fail(r.status);
  return body(r);
}

/** Reads `path` of the folder as text; throws a `FolderFetchError` naming the path. */
export const fetchFolderText = (base: string, path: string, f: FetchLike): Promise<string> =>
  fetchFolderFile(base, path, f, (r) => r.text());

/** M4X: `path` as bytes (an image). A transfer cut short is a `FolderFetchError` too. */
export const fetchFolderBytes = (
  base: string,
  path: string,
  f: FetchLike,
): Promise<Uint8Array<ArrayBuffer>> =>
  fetchFolderFile(base, path, f, async (r) => {
    try {
      return new Uint8Array(await r.arrayBuffer());
    } catch {
      throw Object.assign(new Error(`cannot read ${path}`), { path });
    }
  });

/** `JSON.parse` of a folder file; a parse error names the path. */
export async function fetchFolderJson(base: string, path: string, f: FetchLike): Promise<unknown> {
  const text = await fetchFolderText(base, path, f);
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error(`${path} is not JSON (${String(e)})`, { cause: e });
  }
}
