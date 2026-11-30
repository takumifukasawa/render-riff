import { describe, expect, it } from 'vitest';
import { defaultScene, POST_PROCESS_ACTOR, type Entity, type Scene } from '@render-riff/scene';
import { appSceneRegistry } from '../scene/app-registry';
import {
  DROP_AHEAD,
  decodeDragPayload,
  dragPayloadOf,
  dropPlan,
  dropPoint,
  encodeDragPayload,
  lutApplyTarget,
  type ProjectDragPayload,
} from './project-drop';
import type { ProjectItem } from './project-model';

const sdf: ProjectDragPayload = { kind: 'sdf', path: 'sdf/blob.glsl' };
const lut: ProjectDragPayload = { kind: 'lut', path: 'luts/warm.cube' };
const rec: ProjectDragPayload = { kind: 'recording', path: '/recordings/take.rrclip' };
const shader: ProjectDragPayload = { kind: 'shader', path: 'default/acceleration.glsl' };
const scenePayload: ProjectDragPayload = { kind: 'scene', path: 'scenes/other.scene.json' };

const entity = (id: string, type: string, parent: string | null = null): Entity => ({
  id,
  name: id,
  parent,
  transform: { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
  actor: { type, data: {} },
  components: {},
});
const sceneOf = (...entities: Entity[]): Scene => ({ ...defaultScene(), entities });
const empty: Scene = { ...defaultScene(), entities: [] };

describe('drag payload (custom MIME data)', () => {
  const item = (over: Partial<ProjectItem>): ProjectItem => ({
    path: 'x',
    name: 'x',
    folder: '',
    kind: 'other',
    inert: true,
    ...over,
  });
  it('files carry {kind, path}; folders and project.json are not dragged', () => {
    expect(dragPayloadOf(item({ kind: 'sdf', path: 'sdf/blob.glsl' }))).toEqual(sdf);
    expect(dragPayloadOf(item({ kind: 'dir', path: 'sdf' }))).toBeNull();
    expect(dragPayloadOf(item({ kind: 'project', path: 'project.json' }))).toBeNull();
  });
  it('round-trips; anything else decodes to null', () => {
    expect(decodeDragPayload(encodeDragPayload(lut))).toEqual(lut);
    expect(decodeDragPayload('')).toBeNull();
    expect(decodeDragPayload('{"kind":"lut"}')).toBeNull();
    expect(decodeDragPayload('{"kind":"nope","path":"a"}')).toBeNull();
    expect(decodeDragPayload('not json')).toBeNull();
  });
});

describe('dropPlan: item + target -> one edit or a reason', () => {
  it('SDF map onto the Scene view = a new SDF actor with that map at the drop point', () => {
    expect(dropPlan(sdf, { kind: 'scene-view', point: [1, 0, 2] }, empty, empty)).toEqual({
      ok: true,
      kind: 'add',
      preset: 'sdf',
      parent: null,
      position: [1, 0, 2],
      data: [{ path: ['map'], value: 'blob.glsl' }],
    });
  });
  it('LUT onto the Hierarchy row = a new Post Process Volume using it, as a child of the row', () => {
    const s = sceneOf(entity('a', 'empty'));
    expect(dropPlan(lut, { kind: 'hierarchy', parent: 'a' }, s, empty)).toEqual({
      ok: true,
      kind: 'add',
      preset: 'post-process-volume',
      parent: 'a',
      position: null,
      data: [{ path: ['grade', 'lut', 'path'], value: 'luts/warm.cube' }],
    });
  });
  it('the Hierarchy empty space = the root; a runtime row cannot be a parent; an unknown row = root', () => {
    const rt = sceneOf(entity('r', 'empty'));
    expect(dropPlan(sdf, { kind: 'hierarchy', parent: null }, empty, empty)).toMatchObject({
      ok: true,
      parent: null,
    });
    expect(dropPlan(sdf, { kind: 'hierarchy', parent: 'r' }, empty, rt)).toEqual({
      ok: false,
      reason: expect.stringMatching(/runtime/i),
    });
    expect(dropPlan(sdf, { kind: 'hierarchy', parent: 'gone' }, empty, empty)).toMatchObject({
      ok: true,
      parent: null,
    });
  });
  it('a matching Details field = set that field (SDF map, LUT file)', () => {
    const s = sceneOf(entity('o', 'sdf'), entity('v', POST_PROCESS_ACTOR));
    expect(dropPlan(sdf, { kind: 'field', field: 'sdf-map', entity: 'o' }, s, empty)).toEqual({
      ok: true,
      kind: 'set',
      entity: 'o',
      path: ['actor', 'data', 'map'],
      value: 'blob.glsl',
      label: 'Set SDF map',
    });
    expect(dropPlan(lut, { kind: 'field', field: 'lut', entity: 'v' }, s, empty)).toEqual({
      ok: true,
      kind: 'set',
      entity: 'v',
      path: ['actor', 'data', 'grade', 'lut', 'path'],
      value: 'luts/warm.cube',
      label: 'Set LUT file',
    });
  });
  it('wrong types are refused with a reason (no-drop)', () => {
    const s = sceneOf(entity('o', 'sdf'), entity('v', POST_PROCESS_ACTOR));
    const refused = (p: ProjectDragPayload, t: Parameters<typeof dropPlan>[1]) =>
      dropPlan(p, t, s, empty).ok;
    expect(refused(lut, { kind: 'field', field: 'sdf-map', entity: 'o' })).toBe(false);
    expect(refused(sdf, { kind: 'field', field: 'lut', entity: 'v' })).toBe(false);
    expect(refused(shader, { kind: 'scene-view', point: [0, 0, 0] })).toBe(false);
    expect(refused(shader, { kind: 'hierarchy', parent: null })).toBe(false);
    expect(refused(scenePayload, { kind: 'hierarchy', parent: null })).toBe(false);
    // a field of another entity type, a missing entity
    expect(refused(sdf, { kind: 'field', field: 'sdf-map', entity: 'v' })).toBe(false);
    expect(refused(sdf, { kind: 'field', field: 'sdf-map', entity: 'gone' })).toBe(false);
    // a read-only field (runtime entity)
    expect(refused(sdf, { kind: 'field', field: 'sdf-map', entity: 'o', readOnly: true })).toBe(
      false,
    );
  });
  it('an SDF map not directly in sdf/, or a LUT deeper than one folder, is refused', () => {
    expect(
      dropPlan(
        { kind: 'sdf', path: 'sdf/x/y.glsl' },
        { kind: 'hierarchy', parent: null },
        empty,
        empty,
      ).ok,
    ).toBe(false);
    expect(
      dropPlan(
        { kind: 'sdf', path: 'sdf/bad name.glsl' },
        { kind: 'hierarchy', parent: null },
        empty,
        empty,
      ).ok,
    ).toBe(false);
    const deep = dropPlan(
      { kind: 'lut', path: 'a/b/c.cube' },
      { kind: 'hierarchy', parent: null },
      empty,
      empty,
    );
    expect(deep).toEqual({
      ok: false,
      reason: expect.stringMatching(/one folder under the project/),
    });
  });
  it('a recording is not placed (no clip field; the capture source plays one clip for the app)', () => {
    const r = dropPlan(rec, { kind: 'scene-view', point: [0, 0, 0] }, empty, empty);
    expect(r).toEqual({ ok: false, reason: expect.stringMatching(/double-click/) });
    expect(dropPlan(rec, { kind: 'hierarchy', parent: null }, empty, empty).ok).toBe(false);
  });
});

describe('dropPoint: the Scene view placement', () => {
  it('on the ground plane (y = 0) where the ray hits it', () => {
    const p = dropPoint({ o: [0, 2, 0], d: [0, -Math.SQRT1_2, Math.SQRT1_2] });
    expect(p[0]).toBeCloseTo(0);
    expect(p[1]).toBeCloseTo(0);
    expect(p[2]).toBeCloseTo(2);
  });
  it('in front of the camera when the ray misses the ground (up, parallel, too far)', () => {
    expect(dropPoint({ o: [0, 1, 0], d: [0, 0, -1] })).toEqual([0, 1, -DROP_AHEAD]);
    expect(dropPoint({ o: [0, 1, 0], d: [0, 1, 0] })).toEqual([0, 1 + DROP_AHEAD, 0]);
    const far = dropPoint({ o: [0, 1, 0], d: [0, -0.0001, 0.99999999] });
    expect(far[1]).toBeCloseTo(1);
  });
  it('the origin without a frame (no ray)', () => {
    expect(dropPoint(null)).toEqual([0, 0, 0]);
  });
});

describe('lutApplyTarget (double-click a LUT, Q122)', () => {
  const s2 = sceneOf(entity('v1', POST_PROCESS_ACTOR), entity('v2', POST_PROCESS_ACTOR));
  it('the selected Post Process Volume, else the only one', () => {
    expect(lutApplyTarget(s2, ['v2'], appSceneRegistry)).toEqual({ ok: true, id: 'v2' });
    expect(
      lutApplyTarget(
        sceneOf(entity('v1', POST_PROCESS_ACTOR), entity('c', 'empty')),
        ['c'],
        appSceneRegistry,
      ),
    ).toEqual({ ok: true, id: 'v1' });
  });
  it('a reason without one, or with several and none selected', () => {
    expect(lutApplyTarget(empty, [], appSceneRegistry)).toEqual({
      ok: false,
      reason: expect.stringMatching(/no Post Process in the scene/),
    });
    expect(lutApplyTarget(s2, [], appSceneRegistry)).toEqual({
      ok: false,
      reason: expect.stringMatching(/select the one/),
    });
  });
});
