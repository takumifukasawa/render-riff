import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  defaultScene,
  postProcessData,
  serializeSceneFile,
  type Entity,
  type Scene,
} from '@render-riff/scene';
import { serializeProjectFile } from '../shared/project';
import { scanSceneRefs } from './project-files-refs';
import { roleSpec, rot, testEntity, withRole } from '@render-riff/scene/src/test-builders';

/** PF01 (review spec F1): who uses a file, over every scenes/*.scene.json of the project. */
let tmp: string;
let root: string;
const sdf = (id: string, name: string, map: string): Entity =>
  testEntity({
    id,
    name,
    parent: null,
    transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
    role: 'sdf',
    data: { map, size: [1, 1, 1], color: [1, 1, 1] },
    components: [],
  });
const post = (id: string, name: string, lut: string): Entity =>
  withRole(
    sdf(id, name, 'x.glsl'),
    roleSpec('postProcess', undefined, postProcessData({ 'grade.lut.path': lut })),
  );
const writeScene = (name: string, entities: Entity[]) => {
  const scene: Scene = { ...defaultScene(), entities };
  writeFileSync(join(root, 'scenes', `${name}.scene.json`), serializeSceneFile(scene));
};

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'rr-pf01-refs-'));
  root = join(tmp, 'proj');
  mkdirSync(join(root, 'scenes'), { recursive: true });
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe('scanSceneRefs', () => {
  it('lists SDF maps and LUTs of every scene, naming the scene', async () => {
    writeScene('main', [sdf('a', 'Ball', 'sphere.glsl')]);
    writeScene('b', [sdf('b1', 'Blob', 'blob.glsl'), post('pp', 'Grade', 'luts/warm.cube')]);
    const r = await scanSceneRefs(root);
    expect(r.incomplete).toBeNull();
    expect(r.refs).toEqual([
      { path: 'sdf/sphere.glsl', by: 'SDF object "Ball" in scene "main"', scene: 'main' },
      { path: 'sdf/blob.glsl', by: 'SDF object "Blob" in scene "b"', scene: 'b' },
      { path: 'luts/warm.cube', by: 'Post Process Volume "Grade" in scene "b"', scene: 'b' },
    ]);
  });

  it('a scene that cannot be read is named in `incomplete`, the others still count', async () => {
    writeScene('main', [sdf('a', 'Ball', 'sphere.glsl')]);
    writeFileSync(join(root, 'scenes', 'broken.scene.json'), '{ not json');
    const r = await scanSceneRefs(root);
    expect(r.refs.map((x) => x.scene)).toEqual(['main']);
    expect(r.incomplete).toMatch(/scenes\/broken\.scene\.json/); // the file is named (R702 S8)
    expect(String(r.incomplete).match(/broken\.scene\.json/g)).toHaveLength(1); // once
  });

  it('no scenes folder: nothing, complete', async () => {
    rmSync(join(root, 'scenes'), { recursive: true });
    expect(await scanSceneRefs(root)).toEqual({ refs: [], incomplete: null });
  });

  it('stops at the scene cap and at the deadline, saying so', async () => {
    for (const n of ['a', 'b', 'c']) writeScene(n, [sdf(n, n, `${n}.glsl`)]);
    const capped = await scanSceneRefs(root, { maxScenes: 2 });
    expect(capped.refs).toHaveLength(2);
    expect(capped.incomplete).toMatch(/only the first 2 of 3 scenes/);
    let t = 0;
    const late = await scanSceneRefs(root, { deadlineMs: 10, now: () => (t += 20) });
    expect(late.incomplete).toMatch(/took too long/);
  });

  it('a scene file that is a link out of the project is not read', async () => {
    const outside = join(tmp, 'outside');
    mkdirSync(outside);
    writeFileSync(
      join(outside, 'x.scene.json'),
      serializeSceneFile({ ...defaultScene(), entities: [sdf('s', 'Secret', 'secret.glsl')] }),
    );
    symlinkSync(join(outside, 'x.scene.json'), join(root, 'scenes', 'x.scene.json'));
    const r = await scanSceneRefs(root);
    expect(r.refs).toEqual([]);
  });
});

describe('who uses the files of post/ (G5P4)', () => {
  it('the post files of a shader and the MIDI slots of a post file', async () => {
    mkdirSync(join(root, 'post'));
    const doc = JSON.stringify({ version: 1, id: 'a', shader: 'lines.glsl', point: 'final' });
    writeFileSync(join(root, 'post', 'a.post.json'), doc);
    writeFileSync(join(root, 'post', 'bad.post.json'), '{');
    writeFileSync(
      join(root, 'project.json'),
      serializeProjectFile({
        name: 'P',
        settings: { midi: { targets: { 2: 'post.a.mix', 3: 'post.exposure' } } },
      }),
    );
    const r = await scanSceneRefs(root);
    expect(r.refs).toEqual([
      { path: 'post/lines.glsl', by: 'post pass "a"', scene: '' },
      { path: 'post/a.post.json', by: 'MIDI slot 3 (post.a.mix)', scene: '' },
    ]);
    expect(r.incomplete).toMatch(/post\/bad\.post\.json/);
  });
});

describe('who uses the files of materials/ (M2d)', () => {
  it('the materials of a shader and the meshes of a material, per scene', async () => {
    mkdirSync(join(root, 'materials'));
    // M4U: and the images it names, each once
    const textures = { color: 'wood.png', mask: 'wood.png' };
    const doc = JSON.stringify({ version: 1, id: 'a', shader: 'tint.glsl', textures });
    writeFileSync(join(root, 'materials', 'a.material.json'), doc);
    const mesh = (name: string, data: Record<string, unknown>) =>
      testEntity({ id: name, name, role: 'mesh', sub: 'cube', data });
    writeScene('main', [mesh('Box', { material: 'a' }), mesh('Floor', {})]);
    const { refs, incomplete } = await scanSceneRefs(root);
    expect(refs).toEqual([
      { path: 'materials/a.material.json', by: 'mesh "Box" in scene "main"', scene: 'main' },
      {
        path: 'materials/default.material.json',
        by: 'every mesh without a material of its own (1) in scene "main"',
        scene: 'main',
        implicit: true,
      },
      { path: 'materials/tint.glsl', by: 'material "a"', scene: '' },
      { path: 'textures/wood.png', by: 'material "a"', scene: '' },
    ]);
    expect(incomplete).toBeNull();
  });
});
