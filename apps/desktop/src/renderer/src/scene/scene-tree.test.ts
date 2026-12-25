// SC03: the Hierarchy's pure part: tree rows, names, ids, duplicate (id remap), moves (reparent
// rules, cycles refused) and arrow-key navigation.
import { legacyDefaultScene } from '@render-riff/scene/src/fixtures-v1';
import { describe, expect, it } from 'vitest';
import {
  applySceneOp,
  buildIndex,
  DEFAULT_ENTITY_IDS,
  defineComponent,
  entitiesProblem,
  Entity,
  prop,
  registerComponentType,
  toComponentTypeDef,
  traverse,
  unregisterComponentType,
  type JsonObject,
  type Scene,
} from '@render-riff/scene';
import { quatToEulerDeg, eulerDegToQuat } from '@render-riff/scene';
import { appSceneRegistry } from './app-registry';
import {
  cubeEntity,
  duplicateOp,
  moveOp,
  nameBase,
  navigateTree,
  isReservedEntityId,
  newEntityId,
  topLevelIds,
  treeRows,
  uniqueName,
} from './scene-tree';
import { roleSpec, roleSpecOf, rot, withRole } from '@render-riff/scene/src/test-builders';

const e = (id: string, parent: string | null = null, name = id): Entity => ({
  ...cubeEntity(id, name, parent),
});
const scene = (...entities: Entity[]): Scene => ({ version: 8, entities });
const empty = scene();

/** Children ids of `parent` (null = roots) in sibling order. */
const kids = (s: Scene, parent: string | null) => {
  const idx = buildIndex(s);
  return (parent === null ? idx.roots : (idx.children.get(parent) ?? [])).map((x) => x.id);
};

describe('treeRows', () => {
  // a list where a child comes before its parent, and a runtime entity
  const s = scene(e('b1', 'b'), e('a'), e('b'), e('a1', 'a'), e('a2', 'a'), e('a1x', 'a1'));
  const rt = scene(e('spark'));

  it('depth first in sibling (list) order, runtime layer last', () => {
    expect(treeRows(s, rt).map((r) => [r.id, r.depth, r.layer])).toEqual([
      ['a', 0, 'scene'],
      ['a1', 1, 'scene'],
      ['a1x', 2, 'scene'],
      ['a2', 1, 'scene'],
      ['b', 0, 'scene'],
      ['b1', 1, 'scene'],
      ['spark', 0, 'runtime'],
    ]);
  });

  it('collapsed rows hide their subtree; expanded / hasChildren flags', () => {
    const rows = treeRows(s, empty, new Set(['a']));
    expect(rows.map((r) => r.id)).toEqual(['a', 'b', 'b1']);
    expect(rows[0]).toMatchObject({ hasChildren: true, expanded: false });
    expect(rows[1]).toMatchObject({ hasChildren: true, expanded: true });
    expect(rows[2]).toMatchObject({ hasChildren: false, expanded: false, parent: 'b' });
  });
});

describe('treeRows icons and Missing (A401)', () => {
  it('each row carries its actor type icon / label; a Missing type is flagged', () => {
    const rows = treeRows(
      {
        version: 8,
        entities: [
          ...legacyDefaultScene().entities,
          e('c'),
          withRole(e('h'), roleSpec('hologram', undefined, {})),
        ],
      },
      empty,
    );
    expect(rows.map((r) => [r.id, r.icon, r.typeLabel, r.missing])).toEqual([
      ['particles', 'particles', 'Particles', false],
      ['grid', 'grid', 'Grid', false],
      ['capture-source', 'iphone', 'iPhone Source', false],
      ['sun', 'light-directional', 'Directional Light', false],
      ['main-camera', 'camera', 'Camera', false],
      ['iphone-camera', 'iphone-camera', 'iPhone Camera', false],
      ['orbit-camera', 'virtual-camera', 'Virtual Camera', false],
      ['post-process', 'post-process', 'Post Process Volume', false], // P401
      // G1d: the VFX lanes as particles entities
      ...['pointcloud', 'voxels', 'trails', 'pointcloudAvoid'].map(
        (id) => [id, 'particles', 'Particles', false] as const,
      ),
      ['c', 'cube', 'Cube Mesh', false],
      ['h', 'missing', 'Missing: hologram (type not loaded)', true],
    ]);
  });
});

describe('names and ids', () => {
  it('uniqueName: base, then the first free "base N"', () => {
    expect(uniqueName('Cube', [])).toBe('Cube');
    expect(uniqueName('Cube', ['Cube'])).toBe('Cube 1');
    expect(uniqueName('Cube', ['Cube', 'Cube 1', 'Cube 3'])).toBe('Cube 2');
    expect(uniqueName('Cube', ['Cube 1'])).toBe('Cube');
  });

  it('nameBase strips a number suffix only', () => {
    expect(nameBase('Cube 12')).toBe('Cube');
    expect(nameBase('Cube')).toBe('Cube');
    expect(nameBase('Cube12')).toBe('Cube12');
    expect(nameBase(' 3')).toBe(' 3');
  });

  it('newEntityId skips taken ids', () => {
    let n = 0;
    const seq = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const id = newEntityId(
      (x) => x === 'e-0000000000',
      () => seq[n++ % seq.length]!,
    );
    expect(id).toBe('e-i000000000');
    expect(newEntityId(() => false)).toMatch(/^e-[0-9a-z]{10}$/);
  });

  it('newEntityId never gives a default entity id (SC05), even when nothing is taken', () => {
    const reserved = new Set<string>(Object.values(DEFAULT_ENTITY_IDS));
    // particles, grid, capture-source, sun (T414), main / iphone / orbit camera (C401), the Post
    // Process Volume (P401)
    expect(reserved.size).toBe(8);
    for (const id of reserved) expect(isReservedEntityId(id)).toBe(true);
    expect(isReservedEntityId('e-0000000000')).toBe(false);
    for (const r of [() => 0, () => 0.999999, Math.random])
      for (let i = 0; i < 200; i++) expect(reserved.has(newEntityId(() => false, r))).toBe(false);
  });

  it('a new cube: unit transform, mesh cube without a colour of its own (M1b), a valid entity', () => {
    const c = cubeEntity('c', 'Cube', null);
    expect(c.transform).toEqual({ t: [0, 0, 0], r: rot(), s: [1, 1, 1] });
    expect(roleSpecOf(c)).toEqual(roleSpec('mesh', 'cube', {}));
    expect(c.components.map((x) => x.type)).toEqual(['mesh']); // V604: only the primary
    expect(entitiesProblem([c])).toBeNull();
  });
});

describe('duplicateOp', () => {
  const s = scene(e('a', null, 'Cube'), e('x'), e('a1', 'a'), e('a1x', 'a1'), e('b', 'x'));
  let k = 0;
  const fresh = (taken: (id: string) => boolean) => {
    let id: string;
    do id = `n${k++}`;
    while (taken(id));
    return id;
  };

  it('copies the subtree with fresh ids and remapped parents, right after the original', () => {
    k = 0;
    const d = duplicateOp(s, 'a', fresh)!;
    expect(d.op.entities.map((x) => [x.id, x.parent, x.name])).toEqual([
      ['n0', null, 'Cube 1'],
      ['n1', 'n0', 'a1'],
      ['n2', 'n1', 'a1x'],
    ]);
    expect(d.root).toBe('n0');
    const r = applySceneOp(s, d.op);
    // the copy is the original's next sibling
    expect(kids(r.scene, null)).toEqual(['a', 'n0', 'x']);
    expect(traverse(buildIndex(r.scene)).map((x) => x.id)).toEqual([
      'a',
      'a1',
      'a1x',
      'n0',
      'n1',
      'n2',
      'x',
      'b',
    ]);
    // the original is untouched; values are deep copies
    expect(r.scene.entities.find((x) => x.id === 'a')).toEqual(s.entities[0]);
    expect(d.op.entities[0]!.transform).not.toBe(s.entities[0]!.transform);
  });

  it('a nested entity keeps its parent; the name is unique among its siblings', () => {
    k = 0;
    const s2 = scene(
      e('p'),
      e('c', 'p', 'Cube'),
      e('c1', 'p', 'Cube 1'),
      e('root', null, 'Cube 2'),
    );
    const d = duplicateOp(s2, 'c', fresh)!;
    expect(d.op.entities[0]).toMatchObject({ parent: 'p', name: 'Cube 2' });
    expect(kids(applySceneOp(s2, d.op).scene, 'p')).toEqual(['c', d.root, 'c1']);
  });

  it('fresh ids never collide with existing ones; unknown id = null', () => {
    k = 0;
    const s3 = scene(e('n0'), e('n1', 'n0'));
    const d = duplicateOp(s3, 'n0', fresh)!;
    expect(d.op.entities.map((x) => x.id)).toEqual(['n2', 'n3']);
    expect(duplicateOp(s3, 'nope', fresh)).toBeNull();
  });

  // SC1: a copied rig works on its own; `out` is outside the copied subtree
  const withData = (x: Entity, type: string, data: JsonObject): Entity => ({
    ...x,
    components: [...x.components, { id: type, type, data }],
  });
  /** `rig` > `tgt`, `h` (holder of one more component), and `out`. */
  const rig = (type: string, data: JsonObject) =>
    scene(e('rig'), e('tgt', 'rig'), withData(e('h', 'rig'), type, data), e('out'));
  const copiedData = (s0: Scene, id = 'rig') => {
    k = 0;
    const before = structuredClone(s0);
    const d = duplicateOp(s0, id, fresh)!;
    expect(s0).toEqual(before); // the original keeps its own references
    return d.op.entities.at(-1)!.components.at(-1)!.data;
  };

  it.each([
    ['follow', 'target'],
    ['orbit', 'target'],
    ['camera', 'live'],
    ['output', 'camera'],
  ])('%s.%s: into the copied subtree = the copy, outside = unchanged, null stays', (type, key) => {
    // the copy is n0 (rig) > n1 (tgt), n2 (h)
    expect(copiedData(rig(type, { [key]: 'tgt' }))).toEqual({ [key]: 'n1' });
    expect(copiedData(rig(type, { [key]: 'h' }))).toEqual({ [key]: 'n2' });
    expect(copiedData(rig(type, { [key]: 'out' }))).toEqual({ [key]: 'out' });
    expect(copiedData(rig(type, { [key]: null }))).toEqual({ [key]: null });
    // only the holder is copied: its target is outside the copy
    expect(copiedData(rig(type, { [key]: 'tgt' }), 'h')).toEqual({ [key]: 'tgt' });
  });

  it('ref props by the registered schema; an id in another prop or an unknown type stays', () => {
    const def = defineComponent({
      id: 'sc1Script',
      props: { aim: prop.ref(Entity), other: prop.ref(Entity), note: prop.string() },
    });
    registerComponentType(appSceneRegistry, toComponentTypeDef(def, { owner: 'project' }));
    try {
      const data = { aim: 'tgt', other: 'out', note: 'tgt', stray: 'tgt' };
      expect(copiedData(rig('sc1Script', data))).toEqual({ ...data, aim: 'n1' });
      expect(copiedData(rig('sc1Unknown', { target: 'tgt' }))).toEqual({ target: 'tgt' });
    } finally {
      unregisterComponentType(appSceneRegistry, 'sc1Script');
    }
  });

  it('Timeline Director bindings: the entity ids, not the binding names or the timeline', () => {
    const data = { timeline: 'tgt', bindings: { tgt: 'tgt', Lamp: 'out' }, wrap: 'hold' };
    expect(copiedData(rig('timelineDirector', data))).toEqual({
      ...data,
      bindings: { tgt: 'n1', Lamp: 'out' },
    });
  });
});

describe('moveOp (drag to reparent / reorder)', () => {
  const s = scene(e('a'), e('b'), e('c'), e('a1', 'a'), e('a2', 'a'));
  const apply = (id: string, t: Parameters<typeof moveOp>[2]) => {
    const m = moveOp(s, id, t);
    if (!m.ok) throw new Error(m.reason);
    return applySceneOp(s, m.op).scene;
  };

  it('into a row = its last child', () => {
    const r = apply('c', { parent: 'a', before: null });
    expect(kids(r, 'a')).toEqual(['a1', 'a2', 'c']);
    expect(kids(r, null)).toEqual(['a', 'b']);
  });

  it('before a sibling, also across parents', () => {
    expect(kids(apply('c', { parent: null, before: 'a' }), null)).toEqual(['c', 'a', 'b']);
    expect(kids(apply('a2', { parent: 'a', before: 'a1' }), 'a')).toEqual(['a2', 'a1']);
    const r = apply('b', { parent: 'a', before: 'a2' });
    expect(kids(r, 'a')).toEqual(['a1', 'b', 'a2']);
  });

  it('to the root end', () => {
    const r = apply('a1', { parent: null, before: null });
    expect(kids(r, null)).toEqual(['a', 'b', 'c', 'a1']);
  });

  it('into an empty parent', () => {
    const r = apply('a', { parent: 'b', before: null });
    expect(kids(r, 'b')).toEqual(['a']);
    expect(kids(r, 'a')).toEqual(['a1', 'a2']);
  });

  it('refuses a cycle: into itself or its own subtree', () => {
    expect(moveOp(s, 'a', { parent: 'a', before: null })).toEqual({ ok: false, reason: 'cycle' });
    expect(moveOp(s, 'a', { parent: 'a1', before: null })).toEqual({ ok: false, reason: 'cycle' });
  });

  it('a move that changes nothing is "unchanged"; unknown ids are refused', () => {
    expect(moveOp(s, 'c', { parent: null, before: null })).toEqual({
      ok: false,
      reason: 'unchanged',
    });
    expect(moveOp(s, 'a', { parent: null, before: 'b' })).toEqual({
      ok: false,
      reason: 'unchanged',
    });
    expect(moveOp(s, 'b', { parent: null, before: 'b' })).toEqual({
      ok: false,
      reason: 'unchanged',
    });
    expect(moveOp(s, 'zz', { parent: null, before: null }).ok).toBe(false);
    expect(moveOp(s, 'a', { parent: 'zz', before: null }).ok).toBe(false);
    // `before` must be a child of `parent`
    expect(moveOp(s, 'c', { parent: 'a', before: 'b' }).ok).toBe(false);
  });

  it('every accepted move gives a valid scene (all pairs, all targets)', () => {
    const ids = s.entities.map((x) => x.id);
    for (const id of ids)
      for (const parent of [null, ...ids])
        for (const before of [null, ...ids]) {
          const m = moveOp(s, id, { parent, before });
          if (!m.ok) continue;
          const r = applySceneOp(s, m.op).scene;
          expect(entitiesProblem(r.entities)).toBeNull();
          expect(r.entities.find((x) => x.id === id)!.parent).toBe(parent);
          const sib = kids(r, parent);
          if (before !== null) expect(sib.indexOf(id)).toBe(sib.indexOf(before) - 1);
          else expect(sib[sib.length - 1]).toBe(id);
        }
  });
});

describe('topLevelIds', () => {
  it('drops ids inside another selected subtree and unknown ids', () => {
    const s = scene(e('a'), e('a1', 'a'), e('a1x', 'a1'), e('b'));
    expect(topLevelIds(s, ['a1x', 'a', 'b', 'zz'])).toEqual(['a', 'b']);
    expect(topLevelIds(s, ['a1x', 'a1'])).toEqual(['a1']);
  });
});

describe('navigateTree', () => {
  const s = scene(e('a'), e('a1', 'a'), e('b'));
  const rows = treeRows(s, scene(e('rt')));
  const collapsedRows = treeRows(s, empty, new Set(['a']));

  it('up / down / home / end', () => {
    expect(navigateTree(rows, 'a', 'ArrowDown')).toEqual({ select: 'a1' });
    expect(navigateTree(rows, 'a1', 'ArrowUp')).toEqual({ select: 'a' });
    expect(navigateTree(rows, 'a', 'ArrowUp')).toBeNull();
    expect(navigateTree(rows, 'rt', 'ArrowDown')).toBeNull();
    expect(navigateTree(rows, 'b', 'Home')).toEqual({ select: 'a' });
    expect(navigateTree(rows, 'a', 'End')).toEqual({ select: 'rt' });
    expect(navigateTree(rows, null, 'ArrowDown')).toEqual({ select: 'a' });
    expect(navigateTree(rows, null, 'ArrowUp')).toEqual({ select: 'rt' });
    expect(navigateTree([], null, 'ArrowDown')).toBeNull();
  });

  it('right expands, then goes to the first child; left collapses, then goes to the parent', () => {
    expect(navigateTree(collapsedRows, 'a', 'ArrowRight')).toEqual({ expand: 'a' });
    expect(navigateTree(rows, 'a', 'ArrowRight')).toEqual({ select: 'a1' });
    expect(navigateTree(rows, 'a', 'ArrowLeft')).toEqual({ collapse: 'a' });
    expect(navigateTree(rows, 'a1', 'ArrowLeft')).toEqual({ select: 'a' });
    expect(navigateTree(collapsedRows, 'a', 'ArrowLeft')).toBeNull();
    expect(navigateTree(rows, 'b', 'ArrowRight')).toBeNull();
    expect(navigateTree(rows, 'a', 'x')).toBeNull();
  });
});

describe('rotation: Euler degrees <-> quaternion (V605: YXZ, from @render-riff/scene)', () => {
  const close = (a: readonly number[], b: readonly number[], eps = 1e-6) =>
    a.every((v, i) => Math.abs(v - b[i]!) < eps);

  it('identity, single axes', () => {
    expect(quatToEulerDeg([0, 0, 0, 1])).toEqual([0, 0, 0]);
    expect(close(eulerDegToQuat([90, 0, 0]), [Math.SQRT1_2, 0, 0, Math.SQRT1_2])).toBe(true);
    expect(close(eulerDegToQuat([0, 90, 0]), [0, Math.SQRT1_2, 0, Math.SQRT1_2])).toBe(true);
    expect(close(eulerDegToQuat([0, 0, 90]), [0, 0, Math.SQRT1_2, Math.SQRT1_2])).toBe(true);
  });

  it('euler -> quat -> euler round trip (|x| < 90)', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
    for (let i = 0; i < 500; i++) {
      const e3 = [rnd() * 89, rnd() * 179, rnd() * 179];
      expect(close(quatToEulerDeg(eulerDegToQuat(e3)), e3, 1e-6), JSON.stringify(e3)).toBe(true);
    }
  });

  it('quat -> euler -> quat gives the same rotation (also at gimbal lock)', () => {
    let seed = 11;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
    const same = (a: readonly number[], b: readonly number[]) => {
      const dot = Math.abs(a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]! + a[3]! * b[3]!);
      return Math.abs(dot - 1) < 1e-6;
    };
    for (let i = 0; i < 500; i++) {
      const q = [rnd(), rnd(), rnd(), rnd()];
      const n = Math.hypot(...q);
      const u = q.map((v) => v / n);
      expect(same(eulerDegToQuat(quatToEulerDeg(u)), u)).toBe(true);
    }
    for (const g of [
      [90, 30, 0],
      [-90, -40, 0],
    ]) {
      const q = eulerDegToQuat(g);
      expect(same(eulerDegToQuat(quatToEulerDeg(q)), q)).toBe(true);
    }
  });
});
