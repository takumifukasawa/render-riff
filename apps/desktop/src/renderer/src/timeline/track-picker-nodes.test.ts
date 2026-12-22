import { describe, expect, it } from 'vitest';
import {
  createSceneRegistry,
  registerComponentType,
  type Entity,
  type Scene,
} from '@render-riff/scene';
import { createTimelineAsset, type TimelineAsset, type TimelineTrack } from '@render-riff/timeline';
import type { DeclaredParam } from '../host/protocol';
import { filterTree } from '../kit/tree-picker-model';
import { AUDIO_TAKEN_REASON, bindingTrackGroups, trackPickerModel } from './track-menus';
import {
  AUDIO_LEAF,
  groupIds,
  rowPick,
  rowPickerNodes,
  toolbarPick,
  toolbarPickerNodes,
  toolbarPreferredId,
} from './track-picker-nodes';

/** AT4 (decision 0036 §2 / §3): the picker models as kit TreePicker nodes. */

const registry = createSceneRegistry();
registerComponentType(registry, {
  id: 'spin',
  label: 'Spin',
  owner: 'project',
  addable: true,
  defaultData: () => ({ speed: 1 }),
  props: [{ key: 'speed', kind: 'number', label: 'Speed', default: 1 }],
});
const T = { t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] };
const ent = (id: string, name: string, parent: string | null = null, components: unknown[] = []) =>
  ({ id, name, parent, transform: T, components }) as unknown as Entity;
const root = ent('a', 'Root');
const child = ent('b', 'Child', 'a', [{ id: 's', type: 'spin', data: { speed: 1 } }]);
const cube = ent('c', 'Cube');
const scene = { version: 6, entities: [root, child, cube] } as unknown as Scene;
const dp = (id: string): DeclaredParam => ({ id, type: 'float', range: null, tuple: 0, value: 1 });
const asset = (tracks: TimelineTrack[] = []): TimelineAsset => {
  const a = createTimelineAsset(48_000);
  a.tracks = tracks;
  return a;
};
const model = (a: TimelineAsset, params: DeclaredParam[] | null = [], selected = ['c']) =>
  trackPickerModel({ scene, selectedIds: selected, asset: a, params, outputLinked: true });

describe('toolbar picker nodes', () => {
  it('RA1 (review C2): search matches entity names and param paths, not the group headers or status lines', () => {
    const hit = (m: ReturnType<typeof model>, q: string) =>
      filterTree(toolbarPickerNodes(m), q).map((r) => r.id);
    const m = model(asset(), [dp('vfx.a.x'), dp('vfx.a.y'), dp('bloom')]);
    expect(hit(m, 'scene')).toEqual([]);
    expect(hit(m, 'params')).toEqual([]);
    expect(hit(m, 'entities')).toEqual([]);
    expect(hit(m, 'cube')).toEqual(['entity:c']);
    expect(hit(m, 'vfx.a.x')).toEqual(['param:vfx.a.x']);
    expect(hit(model(asset(), null), 'output')).toEqual([]);
    const empty = trackPickerModel({
      scene: { version: 6, entities: [] } as unknown as Scene,
      selectedIds: [],
      asset: asset(),
      params: [],
      outputLinked: true,
    });
    expect(hit(empty, 'no')).toEqual([]);
  });

  it('Entities (selection first, the rest with their Hierarchy indent), then Scene params', () => {
    const m = model(asset(), [dp('vfx.a.x'), dp('vfx.a.y'), dp('bloom')]);
    const nodes = toolbarPickerNodes(m);
    expect(nodes.map((n) => [n.id, n.label])).toEqual([
      ['entities', 'Entities'],
      ['params', 'Scene params'],
      ['audio', 'Audio'],
    ]);
    expect(nodes[0]!.children!.map((n) => [n.id, n.label, n.indent ?? 0])).toEqual([
      ['entity:c', 'Cube', 0],
      ['entity:a', 'Root', 0],
      ['entity:b', 'Child', 1],
    ]);
    expect(nodes[1]!.children!.map((n) => n.id)).toEqual(['plevel:vfx.a', 'param:bloom']);
    expect(nodes[1]!.children![0]!.children!.map((n) => [n.id, n.rawId])).toEqual([
      ['param:vfx.a.x', 'vfx.a.x'],
      ['param:vfx.a.y', 'vfx.a.y'],
    ]);
    expect(toolbarPreferredId(m)).toBe('entity:c');
    expect(toolbarPreferredId(model(asset(), [], []))).toBeNull();
  });

  it('taken entities / params stay, disabled with the reason; they add nothing', () => {
    const a = asset([
      { id: 'Cube', kind: 'property', binding: 'Cube', clips: [] },
      { id: 'p', kind: 'param', param: 'bloom', clips: [] },
    ]);
    const m = model(a, [dp('bloom'), dp('grade')]);
    const nodes = toolbarPickerNodes(m);
    expect(nodes[0]!.children![0]).toMatchObject({
      id: 'entity:c',
      disabled: true,
      reason: 'Already in the timeline',
    });
    expect(nodes[1]!.children![0]).toMatchObject({
      id: 'param:bloom',
      disabled: true,
      reason: 'Already has a track',
    });
    expect(toolbarPick(m, 'entity:c')).toBeNull();
    expect(toolbarPick(m, 'param:bloom')).toBeNull();
    expect(toolbarPick(m, 'entity:a')).toEqual({ kind: 'entity', id: 'a' });
    expect(toolbarPick(m, 'param:grade')).toMatchObject({
      kind: 'param',
      choice: { kind: 'param', id: 'param:grade' },
    });
  });

  it('a nested param leaf is found; groups and status leaves add nothing', () => {
    const m = model(asset(), [dp('vfx.a.x'), dp('vfx.a.y')]);
    expect(toolbarPick(m, 'param:vfx.a.y')).toMatchObject({ kind: 'param' });
    expect(toolbarPick(m, 'plevel:vfx')).toBeNull();
    expect(toolbarPick(m, 'entities')).toBeNull();
  });

  it('the params status is one disabled leaf of the Scene params branch', () => {
    const asking = toolbarPickerNodes(model(asset(), null));
    expect(asking[1]!.children).toEqual([
      { id: 'params:status', label: 'Asking the output…', disabled: true, unsearched: true },
    ]);
    const none = trackPickerModel({
      scene,
      selectedIds: [],
      asset: asset(),
      params: null,
      outputLinked: false,
    });
    expect(toolbarPickerNodes(none)[1]!.children![0]!.label).toBe(
      'Start the output to list scene params',
    );
  });
});

describe('row picker nodes', () => {
  it('groups like the Inspector, every group listed for the open state; taken disabled', () => {
    const a = asset([
      {
        id: 't',
        kind: 'property',
        binding: 'Child',
        clips: [
          {
            id: 'k',
            start: 0,
            duration: 48_000,
            curves: [{ property: 'transform.t', channel: 0, keys: [] }],
          } as never,
        ],
      },
    ]);
    const groups = bindingTrackGroups(child, registry, a, 'Child');
    const nodes = rowPickerNodes(groups);
    expect(nodes.map((n) => n.label)).toEqual(['Transform', 'Spin', 'Activation', 'Events']);
    expect(groupIds(nodes)).toEqual([
      'pgroup:transform',
      'pgroup:spin',
      'pgroup:activation',
      'pgroup:events',
    ]);
    expect(nodes[0]!.children![0]).toMatchObject({
      id: 'prop:transform.t',
      label: 'Position',
      disabled: true,
      reason: 'Already has a track',
    });
    expect(nodes[1]!.children![0]).toMatchObject({ id: 'prop:spin/speed', label: 'Speed' });
    expect(rowPick(groups, 'prop:transform.t')).toBeNull();
    expect(rowPick(groups, 'prop:spin/speed')).toMatchObject({ kind: 'component' });
    expect(rowPick(groups, 'pgroup:spin')).toBeNull();
  });
});

describe('CA0 (decision 0037 §2.2, §5.1): the Audio / Events leaf slots', () => {
  it('CA5 filled the Audio slot (CA7 filled Events): + Track offers Audio, taken with audio', () => {
    const m = model(asset());
    expect(m.audio).toEqual({ taken: false });
    expect(toolbarPickerNodes(m).map((n) => n.id)).toEqual(['entities', 'params', AUDIO_LEAF]);
    expect(toolbarPick(m, AUDIO_LEAF)).toEqual({ kind: 'audio' });
    const has = model({ ...asset(), audio: { file: 'audio/a.wav' } });
    expect(has.audio).toEqual({ taken: true, reason: AUDIO_TAKEN_REASON });
    expect(toolbarPick(has, AUDIO_LEAF)).toBeNull();
    const groups = bindingTrackGroups(child, registry, asset(), 'Child');
    expect(groups.map((g) => g.id).at(-1)).toBe('events');
  });

  it('an offered Audio leaf comes after Scene params and adds audio; taken, it is disabled', () => {
    const free = { ...model(asset()), audio: { taken: false } };
    const nodes = toolbarPickerNodes(free);
    expect(nodes.map((n) => n.id)).toEqual(['entities', 'params', AUDIO_LEAF]);
    expect(nodes[2]).toEqual({ id: AUDIO_LEAF, label: 'Audio' });
    expect(toolbarPick(free, AUDIO_LEAF)).toEqual({ kind: 'audio' });
    const taken = { ...free, audio: { taken: true, reason: AUDIO_TAKEN_REASON } };
    expect(toolbarPickerNodes(taken)[2]).toMatchObject({
      disabled: true,
      reason: AUDIO_TAKEN_REASON,
    });
    expect(toolbarPick(taken, AUDIO_LEAF)).toBeNull();
  });
});

describe('VFX params of an entity (U11)', () => {
  const particles = (id: string, name: string) => ({
    id,
    name,
    parent: null,
    components: [{ id: 'c', type: 'particles', data: { lane: 'free-particles' } }],
  });
  const m = trackPickerModel({
    scene: {
      version: 8,
      entities: [particles('e-x1', 'Zed cloud'), particles('e-x2', 'Dust')],
    } as unknown as Scene,
    selectedIds: [],
    asset: asset(),
    params: [
      dp('vfx.e-x1.throttle'),
      dp('vfx.e-x1.out.slowR'),
      dp('vfx.e-x1.out.slowG'),
      dp('vfx.e-x2.throttle'),
      dp('vfx.e-x9.throttle'),
      dp('other.e-x1.a'),
      dp('other.e-x1.b'),
    ],
    outputLinked: true,
  });
  const params = toolbarPickerNodes(m).find((n) => n.id === 'params')!.children!;
  const vfx = params.find((n) => n.id === 'plevel:vfx')!.children!;
  it('shows the name; group and leaf ids stay the raw ids', () => {
    expect(vfx.map((n) => [n.id, n.label])).toEqual([
      ['plevel:vfx/e-x1', 'Zed cloud'],
      ['param:vfx.e-x2.throttle', 'Dust.throttle'],
      ['param:vfx.e-x9.throttle', 'e-x9.throttle'],
    ]);
    expect(vfx[0]!.children!.map((n) => n.id)).toEqual([
      'plevel:vfx/e-x1/out',
      'param:vfx.e-x1.throttle',
    ]);
    // only under `vfx`
    expect(params.map((n) => n.label)).toContain('other.e-x1');
  });
  it('is found by the name and by the id', () => {
    const hit = (q: string) => filterTree(params, q).map((r) => r.id);
    expect(hit('zed throttle')).toEqual(['param:vfx.e-x1.throttle']);
    expect(hit('e-x2')).toEqual(['param:vfx.e-x2.throttle']);
    expect(hit('vfx.e-x1.out.slowR')).toEqual(['param:vfx.e-x1.out.slowR']);
  });
});
