import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  registerComponentType,
  unregisterComponentType,
  type Entity,
  type SceneRegistry,
} from '@render-riff/scene';
import { roleSpec, testEntity } from '@render-riff/scene/src/test-builders';
import { appSceneRegistry } from '../scene/app-registry';
import { entityTrackChoices, isKeyableParam } from '../timeline/edit-tracks';
import { recordableField } from '../timeline/record';
import { getComponentSections } from './EntityRows';
import { entitySectionSpecs } from './entity-sections';
import { fieldPathOfRow } from './keep-paths';
import {
  beginTimelineDocTx,
  cancelTimelineDocTx,
  commitTimelineDocTx,
  editTimelineDoc,
  replaceTimelineDocTx,
  undoTimelineDoc,
} from '../timeline/docs';
import { fieldTrackIndexBuilds, type MarkerField } from '../timeline/key-field';
import { recordOff, setRecord } from '../timeline/record-state';
import { DIRECTOR, markerPage, TPF, VEC_TYPE, type MarkerPage } from './key-marker-fixtures';
import {
  keyMarkerTipText,
  keyMarkerView,
  markerFieldOfParam,
  markerFieldOfRow,
} from './key-marker-rows';

/** TBK3 (decision 0032 D3): which inspector rows get a key marker, and for which field. */

const registry: SceneRegistry = appSceneRegistry;
const PROJECT_TYPE = 'tbk3Project';

beforeAll(() => {
  // a project script component (SB03: one row per schema prop, no section of its own)
  registerComponentType(registry, {
    id: PROJECT_TYPE,
    label: 'TBK3 Project',
    owner: 'project',
    addable: true,
    defaultData: () => ({ speed: 1, offset: [0, 0, 0], tint: [1, 1, 1], label: 'x' }),
    props: [
      { key: 'speed', label: 'Speed', kind: 'number' },
      { key: 'offset', label: 'Offset', kind: 'vec3' },
      { key: 'tint', label: 'Tint', kind: 'color' },
      { key: 'label', label: 'Label', kind: 'string' },
    ] as never,
  });
});
afterAll(() => void unregisterComponentType(registry, PROJECT_TYPE));

/** Entities carrying `type`: one per kind (rows can depend on the kind), as role or as component. */
function carriers(type: string): Entity[] {
  const def = registry.components.get(type)!;
  const kinds = def.kinds.length > 0 ? def.kinds.map((k) => k.id) : [undefined];
  return kinds.map((kind) => {
    const required = (def.requires ?? []).map((r, i) => ({
      id: `c-req-${i}`,
      type: r,
      data: registry.components.get(r)?.defaultData() ?? {},
    }));
    if (def.primary)
      return testEntity({
        id: 'e',
        role: roleSpec(type, kind, def.defaultData(kind)),
        components: required,
      });
    return testEntity({
      id: 'e',
      role: roleSpec('empty'),
      components: [...required, { id: 'c-x', type, data: def.defaultData(kind) }],
    });
  });
}

/** Field ids (`+ Track` choice ids) the rows of `e` give a marker to. */
function markedFields(e: Entity): Set<string> {
  const out = new Set<string>();
  for (const s of entitySectionSpecs(e, getComponentSections(), registry))
    for (const r of s.rows) {
      const path = fieldPathOfRow(s.entity, r.key, e, registry);
      if (!path) continue;
      const f = recordableField(e, registry, path);
      expect(f, `${s.id}/${r.key} -> ${path.join('.')}`).not.toHaveProperty('problem');
      if ('problem' in f) continue;
      out.add('component' in f.base ? `${f.base.component}/${f.base.property}` : f.base.property);
    }
  return out;
}

describe('fieldPathOfRow (D3)', () => {
  it('every `+ Track`-offered prop of every component type has a row with a recordable marker path', () => {
    const types = [...registry.components.keys()];
    expect(types).toContain(PROJECT_TYPE);
    const missing: string[] = [];
    const all = new Set<string>();
    for (const type of types) {
      const offered = new Set<string>();
      const marked = new Set<string>();
      for (const e of carriers(type)) {
        for (const c of entityTrackChoices(e, registry))
          if (c.kind === 'component' || c.kind === 'transform') offered.add(c.id);
        for (const f of markedFields(e)) marked.add(f);
      }
      for (const id of offered) if (!marked.has(id)) missing.push(`${type}: ${id}`);
      for (const id of offered) all.add(id);
    }
    expect(missing).toEqual([]);
    // the check saw schema props (vec3 / colour / number), not only the transform
    expect([...all]).toEqual(
      expect.arrayContaining([
        `${PROJECT_TYPE}/speed`,
        `${PROJECT_TYPE}/offset`,
        `${PROJECT_TYPE}/tint`,
      ]),
    );
  });

  it('a non-recordable row has no path: name, enabled, summary, string props, nested post props', () => {
    const e = carriers(PROJECT_TYPE)[0]!;
    const sections = entitySectionSpecs(e, getComponentSections(), registry);
    const of = (key: string) => {
      const s = sections.find((x) => x.rows.some((r) => r.key === key))!;
      return fieldPathOfRow(s.entity, key, e, registry);
    };
    expect(of('entity-name')).toBeNull();
    expect(of('component-enabled')).toBeNull();
    expect(of(`${PROJECT_TYPE}-label`)).toBeNull();
    expect(of(`${PROJECT_TYPE}-speed`)).toEqual(['components', 'c-x', 'data', 'speed']);
    expect(of('transform-rotation')).toEqual(['transform', 'r']);

    const unknown = testEntity({
      id: 'u',
      role: roleSpec('empty'),
      components: [{ id: 'c-s', type: 'someScript', data: { speed: 2 } }],
    });
    const us = entitySectionSpecs(unknown, getComponentSections(), registry);
    const sum = us.find((x) => x.rows.some((r) => r.key === 'summary'))!;
    expect(fieldPathOfRow(sum.entity, 'summary', unknown, registry)).toBeNull();

    const post = carriers('postProcess')[0];
    if (post) {
      const ps = entitySectionSpecs(post, getComponentSections(), registry);
      for (const s of ps)
        for (const r of s.rows)
          if (r.key.startsWith('post-'))
            expect(fieldPathOfRow(s.entity, r.key, post, registry)).toBeNull();
    }
  });
});

describe('+ Track offers params as numeric rows have markers (TP2)', () => {
  it('only numeric declared kinds are offered (the param rows with a marker are the numeric ones)', () => {
    const kinds = ['float', 'int', 'bool', 'enum', 'color', 'vec2', 'vec3'] as const;
    const offered = kinds.filter((type) =>
      isKeyableParam({ id: 'x.y', type, range: null, tuple: 0, value: 0 }),
    );
    expect(offered).toEqual(['float', 'int', 'color', 'vec2', 'vec3']);
  });
});

describe('markerFieldOfRow / markerFieldOfParam', () => {
  it('a row with a path gives the path field; others null', () => {
    const e = carriers(PROJECT_TYPE)[0]!;
    const sections = entitySectionSpecs(e, getComponentSections(), registry);
    const t = sections.find((s) => s.id === 'entity-transform')!;
    const pos = markerFieldOfRow(t.entity, 'transform-position', e, registry);
    expect(pos).toMatchObject({ kind: 'path', key: 'transform.t', channels: 3 });
    expect(markerFieldOfRow(sections[0]!.entity, 'entity-name', e, registry)).toBeNull();
  });

  it('a numeric param row gives the param field (one channel for a component slider)', () => {
    expect(markerFieldOfParam('bloom.strength')).toEqual({
      kind: 'param',
      key: 'param:bloom.strength',
      param: 'bloom.strength',
    });
    expect(markerFieldOfParam('tint', 1)).toMatchObject({ kind: 'param', channel: 1 });
  });
});

// ---- the frame, the views, D6 -------------------------------------------------------------------

const vecField = (p: MarkerPage, i: number) => p.fields[3 + i]!;
const viewOf = (p: MarkerPage, f: MarkerField, entity = 'cube', sd = false) =>
  keyMarkerView(p.store, f, entity, sd);
const tipOf = (p: MarkerPage, f: MarkerField) => keyMarkerTipText(viewOf(p, f)!);

/** One lane-drag move: clip `t<i>c0` of `main` starts at `start` (a replace transaction). */
const moveClip = (p: MarkerPage, i: number, start: number) =>
  replaceTimelineDocTx(p.docs, 'main', [
    { op: 'set', path: ['tracks', `t${i}`, 'clips', `t${i}c0`, 'start'], value: start },
  ]);

describe('key marker views (D1 / D2 / D4 / D8 tips)', () => {
  it('states and tips name the frame and the timeline; the action follows the state', () => {
    const p = markerPage();
    expect(p.fields.map((f) => f.key)).toEqual([
      'transform.t',
      'transform.r',
      'transform.s',
      `${VEC_TYPE}/v`,
      `${VEC_TYPE}#1/v`,
    ]);
    // tick 0: the vec track has keys on all channels
    expect(viewOf(p, vecField(p, 0))).toMatchObject({
      state: 'keyed',
      blocked: null,
      action: 'remove',
    });
    expect(tipOf(p, vecField(p, 0))).toBe('Remove the key at f0 in main');
    expect(viewOf(p, vecField(p, 1))).toMatchObject({ state: 'untracked', action: 'add' });
    expect(tipOf(p, vecField(p, 1))).toBe('Add a track and a key at f0 in main');
    // D4: the key tick is the shown frame (401 ticks = f1)
    p.push({ tick: TPF + 1 });
    expect(viewOf(p, vecField(p, 0))).toMatchObject({ state: 'animated' });
    expect(tipOf(p, vecField(p, 0))).toBe('Add a key at f1 in main');
  });

  it('blocked: the reason with the timeline name replaces the tip; no action', () => {
    const p = markerPage();
    p.env.isLinked = false;
    p.notify();
    expect(viewOf(p, vecField(p, 0))).toMatchObject({
      state: 'keyed',
      blocked: 'No output window linked (timeline main)',
      action: null,
    });
    p.env.isLinked = true;
    p.push({ playing: true });
    expect(viewOf(p, vecField(p, 0))?.blocked).toBe('Pause to key (timeline main)');
    p.push({ playing: false });
    expect(viewOf(p, vecField(p, 0), 'cube', true)?.blocked).toBe(
      'A script drives this field (timeline main)',
    );
  });

  it('D1: Record on keys its pinned timeline; off, the shown one with a director; else none', () => {
    const p = markerPage();
    expect(p.source.read()?.timeline).toBe('main');
    p.env.shownDirector = false;
    p.notify();
    expect(p.source.read()).toBeNull();
    expect(viewOf(p, vecField(p, 0))).toBeNull();
    p.env.shownDirector = true;
    expect(setRecord(p.state, p.env, true)).toBeNull();
    p.env.shownFile = 'other'; // Record pinned main
    p.notify();
    expect(p.source.read()?.timeline).toBe('main');
    recordOff(p.state, null);
    expect(p.source.read()?.timeline).toBe('other');
    p.env.shownFile = null; // the panel closed
    p.notify();
    expect(p.source.read()).toBeNull();
  });

  it('D2: only the primary entity has markers', () => {
    const p = markerPage();
    expect(viewOf(p, vecField(p, 0), 'dir')).toBeNull();
    p.page.primary = 'dir';
    p.notify();
    expect(viewOf(p, vecField(p, 0))).toBeNull();
    p.page.primary = null;
    expect(p.source.read()?.entity).toBe(''); // M2: the frame stays (param rows still read it)
    expect(viewOf(p, vecField(p, 0), 'cube')).toBeNull(); // an entity row has no marker
  });

  it('M2: with nothing selected a param with a track has a live marker; an entity row has none', () => {
    const p = markerPage({ param: 'fx.p' });
    p.page.primary = null;
    p.notify();
    const param = markerFieldOfParam('fx.p');
    const v = viewOf(p, param, '');
    expect(v).toMatchObject({ state: 'keyed', blocked: null, action: 'remove' });
    expect(viewOf(p, param, 'cube')).toBeNull();
    p.page.primary = 'cube';
    p.notify();
    expect(viewOf(p, param, 'cube')).toMatchObject({ state: 'keyed' });
  });

  it('the file not loaded / the director disabled: blocked with their texts', () => {
    const p = markerPage();
    p.env.shownFile = 'gone';
    p.notify();
    expect(viewOf(p, vecField(p, 0))?.blocked).toBe('The timeline is not loaded (timeline gone)');
    p.env.shownFile = 'main';
    const dir = p.page.scene.entities[0]!;
    p.page.scene = {
      ...p.page.scene,
      entities: [
        {
          ...dir,
          components: dir.components.map((c) =>
            c.id === DIRECTOR.component ? { ...c, data: { ...c.data, enabled: false } } : c,
          ),
        },
        ...p.page.scene.entities.slice(1),
      ],
    };
    p.notify();
    expect(viewOf(p, vecField(p, 0))?.blocked).toBe('The director is disabled (timeline main)');
  });

  it('a view keeps its object while token and tip are equal; a frame change only re-runs rows', () => {
    const p = markerPage();
    const v0 = viewOf(p, vecField(p, 1));
    p.push({ tick: 5 * TPF });
    const runs = p.store.runs;
    const v1 = viewOf(p, vecField(p, 1));
    expect(p.store.runs).toBe(runs + 1);
    expect(v1).toBe(v0); // the frame number is read when the tip opens: a scrub keeps the view
    expect(keyMarkerTipText(v1!)).toBe('Add a track and a key at f5 in main');
    // the same shown frame: the frame object is reused, no row re-runs
    p.push({ tick: 5 * TPF + 3 });
    expect(viewOf(p, vecField(p, 1))).toBe(v1);
    expect(p.store.runs).toBe(runs + 1);
    // a scene edit that keeps ids and names: no index build, same view
    const builds = fieldTrackIndexBuilds();
    p.page.scene = { ...p.page.scene, entities: [...p.page.scene.entities] };
    p.notify();
    expect(viewOf(p, vecField(p, 1))).toBe(v1);
    expect(fieldTrackIndexBuilds()).toBe(builds);
  });
});

describe('D6: markers frozen during a transaction on the target file', () => {
  const start = (p: MarkerPage) => {
    const views = p.fields.map((f) => viewOf(p, f));
    expect(beginTimelineDocTx(p.docs, 'main', 'replace', 'Move clip')).toBe(true);
    return views;
  };
  const moves = (p: MarkerPage, n: number) => {
    for (let i = 1; i <= n; i++) {
      expect(moveClip(p, 0, i * TPF).ok).toBe(true);
      for (const f of p.fields) viewOf(p, f);
    }
  };

  it('lane-drag moves: no index build, no row run, the same view objects', () => {
    const p = markerPage();
    const before = start(p);
    const builds = fieldTrackIndexBuilds();
    const runs = p.store.runs;
    moves(p, 50);
    expect(fieldTrackIndexBuilds()).toBe(builds);
    expect(p.store.runs).toBe(runs);
    expect(p.fields.map((f) => viewOf(p, f))).toEqual(before);
    p.fields.forEach((f, i) => expect(viewOf(p, f)).toBe(before[i]));
  });

  it('commit: one index build, the moved field recomputes once', () => {
    const p = markerPage();
    const before = start(p);
    moves(p, 10);
    const builds = fieldTrackIndexBuilds();
    expect(commitTimelineDocTx(p.docs, 'main').ok).toBe(true);
    const after = p.fields.map((f) => viewOf(p, f));
    expect(fieldTrackIndexBuilds()).toBe(builds + 1);
    // the clip starts at f10 now: the playhead (f0) is outside it
    expect(after[3]).toMatchObject({ state: 'animated' });
    expect(after[3]).not.toBe(before[3]);
    // the others kept their objects (same token and tip)
    for (const i of [0, 1, 2, 4]) expect(after[i]).toBe(before[i]);
  });

  it('cancel: back to the start document, no index build, the same views', () => {
    const p = markerPage();
    const before = start(p);
    moves(p, 10);
    const builds = fieldTrackIndexBuilds();
    cancelTimelineDocTx(p.docs, 'main');
    p.fields.forEach((f, i) => expect(viewOf(p, f)).toBe(before[i]));
    expect(fieldTrackIndexBuilds()).toBe(builds);
  });

  it('undo after the commit recomputes from the restored document', () => {
    const p = markerPage();
    start(p);
    moves(p, 3);
    commitTimelineDocTx(p.docs, 'main');
    expect(viewOf(p, vecField(p, 0))?.state).toBe('animated');
    undoTimelineDoc(p.docs, 'main');
    expect(viewOf(p, vecField(p, 0))?.state).toBe('keyed');
  });

  it('a transaction on another file does not freeze the markers', () => {
    const p = markerPage();
    viewOf(p, vecField(p, 0));
    expect(beginTimelineDocTx(p.docs, 'other', 'append')).toBe(true);
    editTimelineDoc(p.docs, 'main', [
      { op: 'set', path: ['tracks', 't0', 'clips', 't0c0', 'start'], value: 4 * TPF },
    ]);
    expect(viewOf(p, vecField(p, 0))?.state).toBe('animated');
  });
});

describe('Play (the clock running)', () => {
  it('ticks advancing: no index build, no row run, the same view objects', () => {
    const p = markerPage();
    p.push({ playing: true });
    const before = p.fields.map((f) => viewOf(p, f));
    const builds = fieldTrackIndexBuilds();
    const runs = p.store.runs;
    for (let i = 1; i <= 100; i++) {
      p.env.clock = i * 100;
      p.push({ tick: i * 2400 });
      p.fields.forEach((f, k) => expect(viewOf(p, f)).toBe(before[k]));
    }
    expect(fieldTrackIndexBuilds()).toBe(builds);
    expect(p.store.runs).toBe(runs);
  });
});

describe('second ids (FU3): the page source hears them', () => {
  it('a param row finds the track on the second id once the output named it', () => {
    const m = markerPage({ param: 'vfx.free-particles.throttle' });
    const f = markerFieldOfParam('vfx.cube.throttle');
    expect(keyMarkerView(m.store, f, 'cube')!.state).toBe('untracked');
    m.page.aliases = new Map([['vfx.free-particles.throttle', 'vfx.cube.throttle']]);
    m.notify();
    expect(keyMarkerView(m.store, f, 'cube')!.state).toBe('keyed');
  });
});
