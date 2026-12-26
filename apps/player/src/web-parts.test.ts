import { describe, expect, it } from 'vitest';
import type { PlayerManifest } from './export-folder';
import { createWebParts, exportedScript } from './web-parts';

const m: PlayerManifest = {
  scene: 'main',
  files: [
    { path: 'audio/a.wav', kind: 'audio', hash: 'h', bytes: 10 },
    { path: 'materials/a.material.json', kind: 'effect', hash: 'h', bytes: 1 },
    { path: 'materials/look.cube', kind: 'lut', hash: 'h', bytes: 1 },
    { path: 'vfx/x.vfx.json', kind: 'effect', hash: 'h', bytes: 1 },
    { path: 'vfx/m.glsl', kind: 'glsl', hash: 'h', bytes: 1 },
    { path: 'vfx/sub/n.glsl', kind: 'glsl', hash: 'h', bytes: 1 },
  ],
  resolution: '1080p',
  limits: {},
  functionFiles: { 'post.grade': 'post/g.glsl' },
  scripts: ['scripts/a.ts'],
  fallback: null,
};

describe('createWebParts', () => {
  const urls: string[] = [];
  const f = async (u: string) => {
    urls.push(u);
    return u.endsWith('missing.glsl')
      ? {
          ok: false,
          status: 404,
          text: async () => '',
          arrayBuffer: async () => new ArrayBuffer(0),
        }
      : {
          ok: true,
          status: 200,
          text: async () => `text of ${u}`,
          arrayBuffer: async () => new ArrayBuffer(0),
        };
  };
  const p = createWebParts('./out/', m, f);

  it('sketch.load reads <name>/<file> of the folder, never the fallback', async () => {
    expect(await p.sketch.load('default')).toBe('text of ./out/default/acceleration.glsl');
    await expect(p.sketch.load('post', 'missing.glsl', 'fallback')).rejects.toMatchObject({
      path: 'post/missing.glsl',
      status: 404,
    });
  });
  it('functionFiles and list come from export.json', async () => {
    expect(await p.sketch.functionFiles()).toEqual({ 'post.grade': 'post/g.glsl' });
    expect(await p.sketch.list('vfx')).toEqual(['m.glsl', 'x.vfx.json']);
  });
  it('watchFolder answers the exported files of the folder once (G5P3a)', async () => {
    const files = await new Promise((onFiles) =>
      p.sketch.watchFolder('materials', { onFiles, onChange: () => {} }),
    );
    expect(files).toEqual([
      { file: 'a.material.json', text: 'text of ./out/materials/a.material.json' },
    ]);
    expect(
      await new Promise((r) => p.sketch.watchFolder('post', { onFiles: r, onChange() {} })),
    ).toEqual([]);
  });
  it('scripts: a new generation lists the exported scripts; URLs point at the .js', async () => {
    const b = await p.scripts.begin({} as never);
    expect(b).toMatchObject({ gen: 1, files: ['scripts/a.ts'], diagnostics: [] });
    expect((await p.scripts.begin({} as never)).gen).toBe(2);
    expect(p.scriptUrl(1, 'scripts/a.ts')).toMatch(/\/out\/scripts\/a\.js$/);
    expect(exportedScript('scripts/x/y.ts')).toBe('scripts/x/y.js');
  });
  it("audio: the export's audio files, offset 0, audible", async () => {
    expect(p.outputAudio.background).toBe(false);
    expect(await p.outputAudio.avOffsetMs()).toBe(0);
    expect((await p.outputAudio.files()).files).toEqual([
      { file: 'audio/a.wav', name: 'a.wav', bytes: 10, mtimeMs: 0 },
    ]);
    expect(p.audioUrl('audio/a.wav', 5)).toBe('./out/audio/a.wav');
  });
});
