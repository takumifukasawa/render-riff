// G401: Scene view icons: which actors get one (every non-mesh, non-SDF actor of both layers, with
// the hierarchy's icon id), where (authored world position, or the runtime pose sent with the
// frame), constant screen size, and the picking rule (nearest to the camera among overlapping
// icons; occlusion by meshes is not tested).
import { describe, expect, it } from 'vitest';
import type { Entity, Scene } from '@render-riff/scene';
import { appSceneRegistry } from '../scene/app-registry';
import { cubeEntity } from '../scene/scene-tree';
import { perspectiveFov } from '../stage3/camera/conventions';
import { invert, lookAtCameraToWorld } from '../stage3/camera/mat4';
import { createViewCamera, projectPoint, type V3, type ViewCamera } from './gizmo-math';
import { sceneWorlds } from './gizmo-scene';
import { hitIcon, iconLayouts, SCENE_ICON, sceneIconsOf } from './scene-icons';
import { roleSpec, type RoleSpec, rot, testEntity } from '@render-riff/scene/src/test-builders';

const W = 800;
const H = 450;
const vcOf = (eye: V3, target: V3 = [0, 0, 0]): ViewCamera =>
  createViewCamera(
    {
      view: Array.from(invert(lookAtCameraToWorld(eye, target))),
      proj: Array.from(perspectiveFov(40, W / H, 0.05, 100)),
      width: W,
      height: H,
    },
    W,
    H,
  )!;
const ent = (id: string, actor: RoleSpec, t: V3, parent: string | null = null): Entity =>
  testEntity({
    id,
    name: id,
    parent,
    transform: { t, r: rot(), s: [1, 1, 1] },
    role: actor,
    components: [],
  });
const scene = (...entities: Entity[]): Scene => ({ version: 7, entities });

describe('scene view icons (G401)', () => {
  const sun = ent('sun', roleSpec('light', 'directional', {}), [0, 2, 0]);
  const spot = ent('spot', roleSpec('light', 'spot', {}), [1, 0, 0]);
  const point = ent('pt', roleSpec('light', 'point', {}), [0, 0, 1], 'spot');
  const grid = ent('grid', roleSpec('grid', undefined, { enabled: true }), [0, 0, 0]);
  const empty = ent('e', roleSpec('empty', undefined, {}), [0, 0, -1]);
  const cam = ent('vc', roleSpec('virtualCamera', undefined, {}), [0, 1, 3]);
  const iphone = ent('iph', roleSpec('iphoneCamera', undefined, {}), [0, 0, 0]);
  const unknown = ent('m', { type: 'notRegistered', data: {} }, [0, 0, 0]);
  const cube = cubeEntity('cube', 'Cube', null);

  it('one icon per non-mesh actor (both layers), the hierarchy icon id, at the world position', () => {
    const s = scene(sun, spot, point, grid, empty, cam, iphone, unknown, cube);
    const rt = scene(ent('rt', roleSpec('empty', undefined, {}), [5, 0, 0]));
    const icons = sceneIconsOf(s, rt, sceneWorlds(s, rt), appSceneRegistry);
    expect(icons.map((i) => [i.id, i.icon])).toEqual([
      ['sun', 'light-directional'],
      ['spot', 'light-spot'],
      ['pt', 'light-point'],
      ['grid', 'grid'],
      ['e', 'empty'],
      ['vc', 'virtual-camera'],
      ['iph', 'iphone-camera'],
      ['m', 'missing'],
      ['rt', 'empty'],
    ]);
    // a child: parent (1, 0, 0) + its local (0, 0, 1)
    expect(icons.find((i) => i.id === 'pt')!.world).toEqual([1, 0, 1]);
  });

  it('runtime poses override the authored position; the skipped id has no icon', () => {
    const s = scene(sun, cam);
    const empty0 = scene();
    const icons = sceneIconsOf(
      s,
      empty0,
      sceneWorlds(s, empty0),
      appSceneRegistry,
      new Map([['vc', [4, 4, 4] as V3]]),
      'sun',
    );
    expect(icons).toEqual([{ id: 'vc', icon: 'virtual-camera', world: [4, 4, 4] }]);
  });

  it('layout: projected centres, far to near; behind the camera dropped', () => {
    const vc = vcOf([0, 0, 5]);
    const l = iconLayouts(vc, [
      { id: 'near', icon: 'grid', world: [0, 0, 2] },
      { id: 'far', icon: 'grid', world: [0, 0, -3] },
      { id: 'behind', icon: 'grid', world: [0, 0, 9] },
    ]);
    expect(l.map((x) => x.id)).toEqual(['far', 'near']);
    const c = projectPoint(vc, [0, 0, 2])!;
    expect(l[1]!.x).toBeCloseTo(c.x, 6);
    expect(l[1]!.y).toBeCloseTo(c.y, 6);
  });

  it('hit: within the radius; the nearest of overlapping icons wins; outside = none', () => {
    const vc = vcOf([0, 0, 5]);
    const l = iconLayouts(vc, [
      { id: 'far', icon: 'grid', world: [0, 0, -3] },
      { id: 'near', icon: 'grid', world: [0, 0, 2] },
      { id: 'side', icon: 'grid', world: [2, 0, 0] },
    ]);
    const centre = { x: W / 2, y: H / 2 };
    expect(hitIcon(l, centre)).toBe('near');
    expect(hitIcon(l, { x: centre.x + SCENE_ICON.hitPx - 1, y: centre.y })).toBe('near');
    expect(hitIcon(l, { x: centre.x, y: centre.y + SCENE_ICON.hitPx + 2 })).toBeNull();
    const side = l.find((x) => x.id === 'side')!;
    expect(hitIcon(l, { x: side.x + 3, y: side.y - 3 })).toBe('side');
  });
});
