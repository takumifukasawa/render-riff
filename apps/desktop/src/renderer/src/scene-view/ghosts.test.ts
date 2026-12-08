// C403 (decision 0015 Q97): which actors the Scene view draws as a ghost of the authored pose
// (behaviour-driven this frame) and where the ghost / live pose sit.
import { describe, expect, it } from 'vitest';
import {
  type JsonObject,
  componentList,
  defaultScene,
  DEFAULT_ENTITY_IDS,
  type Entity,
  type Scene,
} from '@render-riff/scene';
import { legacyDefaultScene } from '@render-riff/scene/src/fixtures-v1';
import { appSceneRegistry } from '../scene/app-registry';
import type { SceneFrameCameraView } from '../host/scene-tab-stream';
import { behaviourDriverOf, ghostsOf } from './ghosts';
import { sceneWorlds } from './gizmo-scene';
import {
  roleDataOf,
  roleSpecOf,
  rot,
  testEntity,
  withRole,
} from '@render-riff/scene/src/test-builders';

const ids = DEFAULT_ENTITY_IDS;
const r = appSceneRegistry;
const edit = (scene: Scene, id: string, f: (e: Entity) => Entity): Scene => ({
  ...scene,
  entities: scene.entities.map((e) => (e.id === id ? f(e) : e)),
});
const plus = (scene: Scene, ...e: Entity[]): Scene => ({
  ...scene,
  entities: [...scene.entities, ...e],
});
const actor = (
  id: string,
  type: string,
  data: Record<string, unknown>,
  components: Record<string, JsonObject> = {},
): Entity =>
  testEntity({
    id,
    name: id,
    parent: null,
    transform: { t: [1, 2, 3], r: rot(), s: [1, 1, 1] },
    role: type,
    data: data,
    components: componentList(...Object.entries(components)),
  });
const vcam = (id: string, components = {}) =>
  actor(
    id,
    'virtualCamera',
    { enabled: true, fov: 50, near: 0.05, far: 100, blendIn: 1 },
    components,
  );
const EYE = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 4, 5, 6, 1];
const view = (id: string, main = false): SceneFrameCameraView => ({
  id,
  c2w: EYE,
  proj: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, -1, 0, 0, -0.1, 0],
  live: false,
  ...(main ? { main: true } : {}),
});

describe('behaviour-driven actors (C403 ghost rule, SA06)', () => {
  it('Orbit / Follow are scripts now: no ghost driver for the default Main Camera or any Orbit / Follow', () => {
    expect(behaviourDriverOf(defaultScene(), r, ids.mainCamera)).toBeNull();
    const scene = plus(
      defaultScene(),
      vcam('orbiter', { orbit: { target: null, distance: 4, yaw: 0, pitch: 0, lag: 0 } }),
      vcam('follower', { follow: { target: 'orbiter', positionLag: 0, rotationLag: 0 } }),
    );
    for (const id of ['orbiter', 'follower', 'nope'])
      expect(behaviourDriverOf(scene, r, id)).toBeNull();
  });

  it('the iPhone Camera (capture-driven) keeps its ghost driver', () => {
    expect(behaviourDriverOf(legacyDefaultScene(), r, ids.iphoneCamera)).toBe('capture');
  });

  it('a Main Camera that a Live shot drives keeps the C402 lock instead (no ghost)', () => {
    const scene = edit(plus(defaultScene(), vcam('shot')), ids.mainCamera, (e) =>
      withRole(e, { ...roleSpecOf(e), data: { ...roleDataOf(e), live: 'shot' } }),
    );
    expect(behaviourDriverOf(scene, r, ids.mainCamera)).toBeNull();
  });
});

describe('ghostsOf (C403)', () => {
  it('a ghost only for a capture-driven actor the frame has a live pose for; authored world + live pose', () => {
    const scene = edit(plus(legacyDefaultScene(), vcam('plain')), ids.iphoneCamera, (e) => ({
      ...e,
      transform: { ...e.transform, t: [7, 8, 9], s: [2, 2, 2] },
    }));
    const worlds = sceneWorlds(scene, { version: 6, entities: [] });
    const g = ghostsOf(scene, r, worlds, [view(ids.iphoneCamera), view('plain')]);
    // 'plain' is not driven: no ghost
    expect(g.map((x) => x.id)).toEqual([ids.iphoneCamera]);
    const m = g[0]!;
    expect(m.driver).toBe('capture');
    expect([m.authored[12], m.authored[13], m.authored[14]]).toEqual([7, 8, 9]);
    // the authored pose as a camera-to-world: the scale stripped
    expect(Math.hypot(m.authored[0]!, m.authored[1]!, m.authored[2]!)).toBeCloseTo(1, 9);
    expect(m.live).toEqual(EYE);
    // no frame pose for the iPhone Camera (capture off): no ghost
    expect(ghostsOf(scene, r, worlds, [view('plain')])).toEqual([]);
  });
});
