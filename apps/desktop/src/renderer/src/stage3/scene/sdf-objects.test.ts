import { describe, expect, it, vi } from 'vitest';
import { srgbToLinear } from '@render-riff/gpu-pass';
import {
  DEFAULT_SDF_COLOR,
  sdfMapFiles,
  type Entity,
  type MaterialDeclaration,
  type Scene,
} from '@render-riff/scene';
import {
  UNKNOWN_MATERIAL,
  type MeshMaterial,
  type MeshMaterialSource,
} from './mesh-material-source';
import { createSdfObjects, syncSdfObjects } from './sdf-objects';
import { textureSetOf, type TextureImage } from './material-textures';
import type { SdfPairSource } from './sdf-pair-source';
import { roleSpec, rot, testEntity, withRole } from '@render-riff/scene/src/test-builders';

const sdf = (id: string, map: string, extra: Partial<Entity> = {}, enabled?: boolean): Entity =>
  withRole(
    testEntity({
      id,
      name: id,
      parent: null,
      transform: { t: [1, 2, 3], r: rot(), s: [2, 2, 2] },
      components: [],
      ...extra,
    }),
    roleSpec('sdf', undefined, {
      map,
      size: [0.5, 0.25, 0.5],
      color: [0.5, 1, 0],
      ...(enabled === undefined ? {} : { enabled }),
    }),
  );
const scene = (entities: Entity[]): Scene => ({ version: 8, entities });

describe('sdf objects from the scene (T416)', () => {
  it('every enabled sdf entity of both layers, world matrix, linear colour, distinct files', () => {
    const o = createSdfObjects();
    const src = {
      scene: scene([
        sdf('a', 'sphere.glsl'),
        sdf('b', 'blob.glsl'),
        sdf('off', 'x.glsl', {}, false),
      ]),
      runtime: scene([sdf('r', 'sphere.glsl')]),
      revision: 3,
    };
    expect(syncSdfObjects(o, src)).toBe(true);
    expect(o.list.map((x) => x.map)).toEqual(['sphere.glsl', 'blob.glsl', 'sphere.glsl']);
    expect(o.files).toEqual(['sphere.glsl', 'blob.glsl']);
    const a = o.list[0]!;
    expect(Array.from(a.model).slice(12, 15)).toEqual([1, 2, 3]);
    expect(a.model[0]).toBe(2);
    expect(a.halfSize).toEqual([0.5, 0.25, 0.5]);
    expect(a.color[0]).toBeCloseTo(srgbToLinear(0.5), 6);
    // the scene still references the disabled object's file (it is compiled when turned on)
    expect(sdfMapFiles([src.scene, src.runtime])).toEqual(['sphere.glsl', 'blob.glsl', 'x.glsl']);
  });

  it('rebuilds only on a revision change; no source = empty', () => {
    const o = createSdfObjects();
    const src = { scene: scene([sdf('a', 'sphere.glsl')]), runtime: scene([]), revision: 1 };
    syncSdfObjects(o, src);
    expect(syncSdfObjects(o, src)).toBe(false);
    expect(o.rebuilds).toBe(1);
    expect(syncSdfObjects(o, { ...src, revision: 2 })).toBe(true);
    expect(syncSdfObjects(o, null)).toBe(true);
    expect(o.list).toEqual([]);
    expect(syncSdfObjects(o, null)).toBe(false);
  });

  it('a child follows its parent', () => {
    const o = createSdfObjects();
    const parent: Entity = testEntity({
      id: 'p',
      name: 'p',
      parent: null,
      transform: { t: [10, 0, 0], r: rot(), s: [1, 1, 1] },
      role: 'empty',
      data: {},
      components: [],
    });
    syncSdfObjects(o, {
      scene: scene([parent, sdf('c', 'sphere.glsl', { parent: 'p' })]),
      runtime: scene([]),
      revision: 1,
    });
    expect(o.list[0]!.model[12]).toBe(11);
  });
});

describe('materials of SDF objects (M4S)', () => {
  const param = (offset: number, name: string) => ({
    ...{ name, type: 'float' as const, doc: '', unit: null, min: null, max: null },
    ...{ default: [0], offset, size: 1 },
  });
  const DECL: MaterialDeclaration = { doc: null, params: [param(0, 'a'), param(1, 'b')] };
  function setup() {
    const by: Record<string, MeshMaterial> = {
      default: { shader: null, values: { color: [0, 0, 1] }, declaration: undefined },
      plain: {
        shader: null,
        values: { color: [1, 0, 0], roughness: 0.25 },
        declaration: undefined,
      },
      glsl: {
        ...{ shader: 'w.glsl', declaration: DECL },
        values: {
          user: new Map([
            ['a', 1],
            ['b', 2],
          ]),
        },
      },
    };
    const waits = new Set<string>();
    const state = { revision: 0, pairs: 0, live: null as ReturnType<SdfPairSource['live']> };
    const warn = vi.fn();
    const o = createSdfObjects({ warn });
    const materials: MeshMaterialSource = {
      revision: () => state.revision,
      of: (id) => by[id] ?? UNKNOWN_MATERIAL,
      waiting: (id) => waits.has(id),
      imaged: () => false, // (what the pairs are built for: sdf-material-pairs.test.ts)
      pipeline: () => null,
    };
    const pairs: SdfPairSource = {
      ...{ revision: () => state.pairs, live: () => state.live, pipeline: () => null },
    };
    let revision = 0;
    const show = (data: Record<string, unknown>, moved = true) => {
      const e = sdf('s', 'm.glsl');
      const c = e.components[0]!;
      const rest = { ...c.data };
      delete rest['color'];
      if (moved) revision++;
      const entity = { ...e, components: [{ ...c, data: { ...rest, ...data } }] };
      const src = { scene: scene([entity]), runtime: scene([]), revision };
      const rebuilt = syncSdfObjects(o, src, { materials, pairs });
      return { rebuilt, ...o.list[0]! };
    };
    return { by, waits, state, warn, show };
  }
  const near = (x: ArrayLike<number> | undefined, at: number, want: number[]) =>
    want.forEach((v, i) => expect(x![at + i]).toBeCloseTo(v, 5));

  it('without a material: its own colour and the built-in values, never `default`', () => {
    const t = setup();
    const own = t.show({});
    expect(own.shader).toBeNull();
    near(own.material, 0, [...DEFAULT_SDF_COLOR.map(srgbToLinear), 1, 0, 0, 0, 0, 0.5, 0, 1, 1]);
    near(t.show({ color: [0, 1, 0] }).material, 0, [0, 1, 0]);
    near(t.show({ params: { roughness: 0.1 } }).material, 8, [0.1]);
    expect(t.warn).not.toHaveBeenCalled();
  });

  it('with one: its values under the entity ones; packed again when the materials change', () => {
    const t = setup();
    const data = { material: 'plain', params: { metallic: 1, nope: 3 } };
    const shown = t.show(data);
    near(shown.material, 0, [1, 0, 0]);
    near(shown.material, 8, [0.25, 1]);
    expect(t.warn).toHaveBeenCalledOnce();
    expect(t.show(data, false).rebuilt).toBe(false);
    t.by['plain'] = { shader: null, values: { color: [0, 1, 0] }, declaration: undefined };
    t.state.revision++;
    near(t.show(data, false).material, 0, [0, 1, 0]);
    expect(t.warn).toHaveBeenCalledOnce();
  });

  it('the params go where the pipeline that draws reads them, also an older one', () => {
    const t = setup();
    const data = { material: 'glsl', params: { b: 5 } };
    const shown = t.show(data);
    expect(shown.shader).toBe('w.glsl');
    near(shown.material, 12, [1, 5]);
    // the pair still runs a text that declared the params in another order, and one more
    t.state.live = {
      textured: false,
      declaration: { doc: null, params: [param(0, 'b'), { ...param(1, 'old'), default: [9] }] },
    };
    t.state.pairs++;
    near(t.show(data, false).material, 12, [5, 9, 0]);
  });

  it('M4X: the images and their bits only once a pipeline that reads them draws it', () => {
    const t = setup();
    const image = { id: 1 } as TextureImage;
    const set = textureSetOf([image, null, null, image, null, null, null, null])!;
    t.by['plain'] = { ...t.by['plain']!, textures: set };
    t.by['glsl'] = { ...t.by['glsl']!, textures: set };
    for (const material of ['plain', 'glsl']) {
      t.state.live = null;
      let shown = t.show({ material });
      expect(shown.images).toBeNull();
      near(shown.material, 7, [0]);
      t.state.live = { declaration: DECL, textured: false };
      expect(t.show({ material }).images).toBeNull();
      t.state.live = { declaration: DECL, textured: true };
      t.state.pairs++;
      shown = t.show({ material }, false);
      expect(shown.images).toBe(set);
      near(shown.material, 7, [0b1001]);
    }
    // M4N: a normal image alone is drawn too
    const normal = textureSetOf([null, image])!;
    t.by['plain'] = { ...t.by['plain']!, textures: normal };
    const mapped = t.show({ material: 'plain' });
    expect(mapped.images).toBe(normal);
    near(mapped.material, 7, [0b10]);
    // nothing the built-in look draws: the map file`s own pipeline
    const declared = textureSetOf([null, null, null, null, image])!;
    t.by['plain'] = { ...t.by['plain']!, textures: declared };
    expect(t.show({ material: 'plain' }).images).toBeNull();
  });

  it('keeps its look while a new material is on its way', () => {
    const t = setup();
    t.show({ color: [0, 1, 0] });
    t.waits.add('glsl');
    const waiting = t.show({ material: 'glsl', color: [1, 1, 1] });
    expect(waiting.shader).toBeNull();
    near(waiting.material, 0, [0, 1, 0]);
    t.waits.clear();
    t.state.revision++;
    expect(t.show({ material: 'glsl' }).shader).toBe('w.glsl');
  });
});
