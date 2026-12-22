// VI3: the stage-3 lanes follow their entity's world matrix.
import { describe, expect, it, vi } from 'vitest';
import type { Scene } from '@render-riff/scene';
import { BUILTIN_EFFECTS } from '@render-riff/vfx';
import { createAppVfxLayer } from './vfx-layer';
import { laneInstancesFor, sceneVfxInstances } from './scene-lanes';
import { laneWorldMatrices, syncLaneTransforms } from './lane-transforms';
import type { SceneSystemsSource } from '../scene/scene-systems';

type T3 = [number, number, number];
const entity = (
  id: string,
  t: T3,
  parent: string | null = null,
  lane: string | null = 'trails',
) => ({
  id,
  name: `N-${id}`,
  parent,
  transform: { t, r: [0, 0, 0], s: [1, 1, 1] },
  components: lane ? [{ id: 'c-particles', type: 'particles', data: { lane, enabled: true } }] : [],
});
const scene = (entities: unknown[]) => ({ version: 8, entities }) as unknown as Scene;
const src = (
  entities: unknown[],
  runtime: unknown[] = [],
  over: Partial<SceneSystemsSource> = {},
): SceneSystemsSource => ({
  scene: scene(entities),
  runtime: scene(runtime),
  revision: 1,
  name: 'main',
  source: 'editor',
  ...over,
});
const layerFor = (s: SceneSystemsSource) =>
  createAppVfxLayer({
    instances: laneInstancesFor(sceneVfxInstances(s), (e) => BUILTIN_EFFECTS.get(e) ?? null)
      .instances,
  });
const xOf = (layer: ReturnType<typeof layerFor>) =>
  Object.fromEntries(layer.lanes.map((l) => [l.ctl.id, l.model.model[12]]));

describe('lane transforms (VI3)', () => {
  it('a lane follows its entity, its parent and the runtime layer; back to the identity without a scene', () => {
    const s = src(
      [entity('p', [1, 0, 0], null, null), entity('a', [0.5, 0, 0], 'p'), entity('b', [0, 0, 0])],
      [entity('r', [-2, 0, 0])],
    );
    const layer = layerFor(s);
    const o = { warn: vi.fn(), reported: new Set<string>() };
    syncLaneTransforms(layer, s, o);
    expect(xOf(layer)).toEqual({ a: 1.5, b: 0, r: -2 });
    syncLaneTransforms(layer, { ...s, source: 'none' }, o);
    expect(xOf(layer)).toEqual({ a: 0, b: 0, r: 0 });
  });

  it('an id in both layers is the scene one; no lanes = no matrices computed', () => {
    const s = src([entity('a', [1, 0, 0])], [entity('a', [2, 0, 0])]);
    expect(laneWorldMatrices(s, ['a']).get('a')![12]).toBe(1);
    expect(laneWorldMatrices(s, []).size).toBe(0);
  });

  it('reports the placed lanes of a freshly loaded scene once, not later moves', () => {
    const o = { warn: vi.fn(), reported: new Set<string>() };
    const s = src([
      entity('a', [1, 0, 0]),
      entity('b', [0, 0, 0]),
      entity('later', [2, 0, 0], null, 'notReadYet'),
      entity('free', [3, 0, 0], null, 'free-particles'),
      entity('mesh', [3, 0, 0], null, null),
    ]);
    const layer = layerFor(s);
    syncLaneTransforms(layer, { ...s, source: 'last-good' }, o);
    expect(o.warn).not.toHaveBeenCalled(); // the editor's scene follows
    syncLaneTransforms(layer, s, o);
    syncLaneTransforms(layer, { ...s, revision: 2 }, o);
    expect(o.warn).toHaveBeenCalledTimes(1);
    expect(o.warn.mock.calls[0]![0]).toContain('particles of N-a, N-later, N-free (');
    // loaded at the identity, moved by an edit: the user sees it move
    const at0 = src([entity('a', [0, 0, 0])], [], { name: 'other' });
    syncLaneTransforms(layer, at0, o);
    syncLaneTransforms(layer, src([entity('a', [1, 0, 0])], [], { name: 'other' }), o);
    expect(o.warn).toHaveBeenCalledTimes(1);
  });
});
