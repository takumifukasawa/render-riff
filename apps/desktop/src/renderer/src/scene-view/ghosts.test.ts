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
): Entity => ({
  id,
  name: id,
  parent: null,
  transform: { t: [1, 2, 3], r: [0, 0, 0, 1], s: [1, 1, 1] },
  actor: { type, data },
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

describe('behaviour-driven actors (C403 ghost rule)', () => {
  it('the default Main Camera (Orbit, Live empty) is Orbit-driven', () => {
    expect(behaviourDriverOf(defaultScene(), r, ids.mainCamera)).toBe('orbit');
  });

  it('Orbit / Follow on any actor, the iPhone Camera (capture); a disabled Orbit or a Follow without a target is not', () => {
    const scene = plus(
      defaultScene(),
      vcam('orbiter', { orbit: { target: null, distance: 4, yaw: 0, pitch: 0, lag: 0 } }),
      vcam('follower', { follow: { target: 'orbiter', positionLag: 0, rotationLag: 0 } }),
      vcam('lost', { follow: { target: null, positionLag: 0, rotationLag: 0 } }),
      vcam('off', {
        orbit: { target: null, distance: 4, yaw: 0, pitch: 0, lag: 0, enabled: false },
      }),
      vcam('plain'),
      actor(
        'lamp',
        'light',
        { color: [1, 1, 1], intensity: 1 },
        {
          orbit: { target: null, distance: 4, yaw: 0, pitch: 0, lag: 0 },
        },
      ),
    );
    expect(behaviourDriverOf(scene, r, 'orbiter')).toBe('orbit');
    expect(behaviourDriverOf(scene, r, 'follower')).toBe('follow');
    expect(behaviourDriverOf(scene, r, 'lamp')).toBe('orbit');
    for (const id of ['lost', 'off', 'plain', 'nope'])
      expect(behaviourDriverOf(scene, r, id)).toBeNull();
    expect(behaviourDriverOf(legacyDefaultScene(), r, ids.iphoneCamera)).toBe('capture');
  });

  it('a Main Camera that a Live shot drives keeps the C402 lock instead (no ghost)', () => {
    const scene = edit(plus(defaultScene(), vcam('shot')), ids.mainCamera, (e) => ({
      ...e,
      actor: { ...e.actor, data: { ...e.actor.data, live: 'shot' } },
    }));
    expect(behaviourDriverOf(scene, r, ids.mainCamera)).toBeNull();
  });
});

describe('ghostsOf (C403)', () => {
  it('a ghost only for a driven actor the frame has a live pose for; authored world + live pose', () => {
    const scene = edit(
      plus(
        defaultScene(),
        vcam('orbiter', { orbit: { target: null, distance: 4, yaw: 0, pitch: 0, lag: 0 } }),
        vcam('plain'),
      ),
      ids.mainCamera,
      (e) => ({ ...e, transform: { ...e.transform, t: [7, 8, 9], s: [2, 2, 2] } }),
    );
    const worlds = sceneWorlds(scene, { version: 5, entities: [] });
    const g = ghostsOf(scene, r, worlds, [view(ids.mainCamera, true), view('plain')]);
    // 'orbiter' is driven but the frame carries no pose for it (not shown this frame): no ghost
    expect(g.map((x) => x.id)).toEqual([ids.mainCamera]);
    const m = g[0]!;
    expect(m.driver).toBe('orbit');
    expect(m.main).toBe(true);
    expect([m.authored[12], m.authored[13], m.authored[14]]).toEqual([7, 8, 9]);
    // the authored pose as a camera-to-world: the scale stripped
    expect(Math.hypot(m.authored[0]!, m.authored[1]!, m.authored[2]!)).toBeCloseTo(1, 9);
    expect(m.live).toEqual(EYE);
  });
});
