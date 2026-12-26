import { describe, expect, it } from 'vitest';
import {
  exportBase,
  fetchFolderJson,
  fetchFolderText,
  folderUrl,
  isFolderFetchError,
  parsePlayerManifest,
  type FetchLike,
} from './export-folder';

const base = {
  format: 'render-riff.export',
  version: 1,
  profile: 'webgpu-player',
  scene: 'main',
  files: [{ path: 'audio/a b.wav', kind: 'audio', hash: 'h', bytes: 3 }],
  report: { notes: [] },
};

describe('exportBase', () => {
  it('PL1: only the dev server page takes the folder from ?export=', () => {
    const query = new URLSearchParams('?export=fixture/');
    expect(exportBase(query, true)).toBe('fixture/');
    expect(exportBase(new URLSearchParams(''), true)).toBe('./');
    expect(exportBase(query, false)).toBe('./');
  });
});

describe('parsePlayerManifest', () => {
  it('reads F6-2 export.json with defaults for the player fields', () => {
    const r = parsePlayerManifest(base);
    expect(r).toEqual({
      ok: true,
      manifest: {
        scene: 'main',
        files: base.files,
        resolution: '1080p',
        limits: {},
        functionFiles: {},
        scripts: [],
        fallback: null,
      },
    });
  });
  it('reads resolution, limits, functionFiles, scripts', () => {
    const r = parsePlayerManifest({
      ...base,
      resolution: '720p',
      limits: { maxBufferSize: 4, bad: 'x' },
      functionFiles: { 'post.grade': 'post/g.glsl' },
      scripts: ['scripts/a.ts', 3],
    });
    expect(r.ok && r.manifest).toMatchObject({
      resolution: '720p',
      limits: { maxBufferSize: 4 },
      functionFiles: { 'post.grade': 'post/g.glsl' },
      scripts: ['scripts/a.ts'],
    });
  });
  it('refuses a body that is not an export', () => {
    expect(parsePlayerManifest({}).ok).toBe(false);
    expect(parsePlayerManifest({ ...base, scene: '' }).ok).toBe(false);
  });
});

describe('folder files', () => {
  it('encodes each segment under the base', () => {
    expect(folderUrl('./x/', 'audio/a b.wav')).toBe('./x/audio/a%20b.wav');
  });
  const respond =
    (status: number, body = ''): FetchLike =>
    async () => ({
      ok: status < 400,
      status,
      text: async () => body,
      arrayBuffer: async () => new ArrayBuffer(0),
    });
  it('a 404 throws an error naming the path and status', async () => {
    const e = await fetchFolderText('/', 'scenes/m.scene.json', respond(404)).catch((x) => x);
    expect(isFolderFetchError(e) && e.path).toBe('scenes/m.scene.json');
    expect(e.status).toBe(404);
  });
  it('a failed request (file://, offline) throws with the path and no status', async () => {
    const e = await fetchFolderText('/', 'export.json', () =>
      Promise.reject(new TypeError('x')),
    ).catch((x) => x);
    expect(isFolderFetchError(e) && e.path).toBe('export.json');
    expect(e.status).toBeUndefined();
  });
  it('json', async () => {
    expect(await fetchFolderJson('/', 'a.json', respond(200, '{"a":1}'))).toEqual({ a: 1 });
    await expect(fetchFolderJson('/', 'a.json', respond(200, '{'))).rejects.toThrow(/a\.json/);
  });
});

describe('parsePlayerManifest fallback (F6-10)', () => {
  it('reads a valid fallback name and drops anything else', () => {
    const base = { format: 'render-riff.export', scene: 's' };
    const get = (f: unknown) => {
      const r = parsePlayerManifest({ ...base, fallback: f });
      return r.ok ? r.manifest.fallback : 'bad';
    };
    expect(get('fallback.webm')).toBe('fallback.webm');
    expect(get('../x.mp4')).toBeNull();
    expect(get(5)).toBeNull();
  });
});
