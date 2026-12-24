// @vitest-environment jsdom
// TB7b (decision 0029 §7): the Timeline panel's editing controls in a DOM: read-only without an
// edit target; with one, the track row selection, + Key at the playhead (D2), Remove, + Track from
// the selected entity, the duration field and the detail row. The lanes' pointer logic is pure
// (edit-selection / edit-drag tests); the canvas is not drawn here.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSceneRegistry, type Entity, type Scene } from '@render-riff/scene';
import type { TimelineAsset } from '@render-riff/timeline';
import { applyTimelineSnapshot, createTimelineDocs, timelineDoc, type TimelineDocs } from './docs';
import { docsEditTarget } from './edit-target';
import { runFromApi } from '../api/origin';
import { gestureAsset } from './gesture-fixtures';
import { TimelineView, type TimelineEdit, type TimelineViewProps } from './TimelinePanel';
import { getTimelinePanel } from './commands-panel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    disconnect() {}
  };
  HTMLCanvasElement.prototype.getContext = (() => null) as never;
  Element.prototype.setPointerCapture ??= () => {};
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = '';
});

const cam = {
  id: 'e1',
  name: 'Cam',
  parent: null,
  transform: { t: [1, 2, 3], r: [0, 0, 0], s: [1, 1, 1] },
  components: [],
} as unknown as Entity;
const scene = { version: 8, entities: [cam] } as unknown as Scene;

function docsWith(asset: TimelineAsset): TimelineDocs {
  const docs = createTimelineDocs({
    save: () => new Promise(() => {}),
    log: () => {},
    setTimer: () => 0,
    clearTimer: () => {},
  });
  applyTimelineSnapshot(docs, {
    seq: 1,
    timelines: [{ name: 'a', status: 'ok', timeline: asset, rev: 1 }],
  });
  return docs;
}

function props(docs: TimelineDocs | null): TimelineViewProps {
  const asset = docs ? timelineDoc(docs, 'a')! : gestureAsset();
  const edit: TimelineEdit | null = docs
    ? {
        target: docsEditTarget(docs, 'a'),
        banner: null,
        onReload: () => {},
        params: [],
        declaredIds: null,
        refreshParams: () => {},
        entity: cam,
        registry: createSceneRegistry(),
      }
    : null;
  return {
    name: 'a',
    asset,
    scene,
    director: null,
    dirView: {
      previewing: true,
      at: 0,
      director: {
        entity: 'd',
        component: 'c',
        timeline: 'a',
        tick: 6000,
        playing: false,
        wrap: 'hold',
        duration: asset.duration,
        tickResolution: asset.tickResolution,
      },
    } as TimelineViewProps['dirView'],
    edit,
  };
}

const q = (sel: string) => {
  const el = document.querySelector(sel);
  if (!el) throw new Error(`no ${sel}`);
  return el as HTMLElement;
};
const tid = (id: string) => q(`[data-testid="${id}"]`);
/** Re-render with the store's current document (the panel does it through `useTimelineDoc`). */
const rerender = (docs: TimelineDocs) => act(() => root.render(<TimelineView {...props(docs)} />));
const pointer = (el: Element, type: string, clientX = 0) => {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, button: 0 });
  Object.defineProperty(e, 'pointerId', { value: 1 });
  act(() => void el.dispatchEvent(e));
};
const typeInto = (el: HTMLInputElement, text: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });

describe('Timeline panel editing (DOM)', () => {
  it('without an edit target the panel is read-only', () => {
    act(() => root.render(<TimelineView {...props(null)} />));
    expect(tid('timeline-info').textContent).toContain('read-only');
    expect(document.querySelector('[data-testid="timeline-add-track"]')).toBeNull();
  });

  it('+ Key on a selected binding row keys every curve under it at the playhead', () => {
    const docs = docsWith(gestureAsset());
    rerender(docs);
    expect((tid('timeline-add-key') as HTMLButtonElement).disabled).toBe(true);
    act(() => tid('timeline-row-binding:Cam').click());
    act(() => tid('timeline-add-key').click());
    const t = timelineDoc(docs, 'a')!.tracks[0]!;
    const curves = t.kind === 'property' ? t.clips[0]!.curves : [];
    expect(curves.map((c) => c.keys.some((k) => k.tick === 2000))).toEqual([true, true, true]);
    rerender(docs);
    expect(tid('timeline-detail').getAttribute('data-kind')).toBe('keys');
  });

  it('+ Key on an empty param channel takes the value read at the press, not the last fetch', async () => {
    const asset = gestureAsset();
    const p1 = asset.tracks.find((t) => t.id === 'p1')!;
    if (p1.kind === 'param') p1.clips[0]!.curves[0]!.keys = [];
    const docs = docsWith(asset);
    const base = props(docs);
    const bloom = (value: number) => ({
      id: 'post.bloom',
      type: 'float' as const,
      range: null,
      tuple: 0,
      value,
    });
    const edit: TimelineEdit = {
      ...base.edit!,
      params: [bloom(0.1)],
      readValues: (need) => {
        expect(need).toEqual({ entities: [], params: true });
        return Promise.resolve({ live: false, liveEntity: () => null, params: [bloom(0.7)] });
      },
    };
    act(() => root.render(<TimelineView {...base} edit={edit} />));
    act(() => tid('timeline-row-param:p1').click());
    await act(async () => tid('timeline-add-key').click());
    const t = timelineDoc(docs, 'a')!.tracks.find((x) => x.id === 'p1')!;
    const keys = t.kind === 'param' ? t.clips[0]!.curves[0]!.keys : [];
    expect(keys.map((k) => k.value)).toEqual([0.7]);
  });

  it('S1c: K from the API on a live-output param is refused after the value read; a press keys', async () => {
    const asset = gestureAsset();
    const p1 = asset.tracks.find((t) => t.id === 'p1')!;
    if (p1.kind !== 'param') throw new Error('p1');
    p1.param = 'panic.mode';
    const docs = docsWith(asset);
    const base = props(docs);
    const edit: TimelineEdit = {
      ...base.edit!,
      readValues: () => Promise.resolve({ live: false, liveEntity: () => null, params: null }),
    };
    act(() => root.render(<TimelineView {...base} edit={edit} />));
    act(() => tid('timeline-row-param:p1').click());
    const before = timelineDoc(docs, 'a');
    let answer: unknown;
    act(() => void (answer = runFromApi(() => getTimelinePanel()!.addKey())));
    await act(async () => {
      await expect(answer).rejects.toMatchObject({ apiError: { code: 'disabled' } });
    });
    expect(timelineDoc(docs, 'a')).toBe(before);
    await act(async () => tid('timeline-add-key').click());
    expect(timelineDoc(docs, 'a')).not.toBe(before);
  });

  it('+ Key in Play takes the output live value over the curve and the document', async () => {
    const docs = docsWith(gestureAsset());
    const base = props(docs);
    const live = { ...cam, transform: { t: [40, 50, 60], r: [0, 0, 0], s: [1, 1, 1] } } as Entity;
    const edit: TimelineEdit = {
      ...base.edit!,
      readValues: (need) => {
        expect(need.entities).toEqual(['e1']);
        return Promise.resolve({
          live: true,
          liveEntity: (id) => (id === 'e1' ? live : null),
          params: null,
        });
      },
    };
    act(() => root.render(<TimelineView {...base} edit={edit} />));
    act(() => tid('timeline-row-binding:Cam').click());
    await act(async () => tid('timeline-add-key').click());
    const t = timelineDoc(docs, 'a')!.tracks[0]!;
    const curves = t.kind === 'property' ? t.clips[0]!.curves : [];
    const at = (i: number) => curves[i]!.keys.find((k) => k.tick === 2000)?.value;
    // x / y: the live transform; the light intensity: no live value there, so the curve
    expect([at(0), at(1), at(2)]).toEqual([40, 50, 1]);
  });

  it('Remove drops the selected row tracks', () => {
    const docs = docsWith(gestureAsset());
    rerender(docs);
    act(() => tid('timeline-row-param:p1').click());
    act(() => tid('timeline-remove-track').click());
    expect(timelineDoc(docs, 'a')!.tracks.map((t) => t.id)).toEqual(['mv', 'act']);
  });

  it('RA1 (review S2): Remove on the Scene params row is disabled and says why', () => {
    const docs = docsWith(gestureAsset());
    rerender(docs);
    act(() => tid('timeline-row-params').click());
    const remove = tid('timeline-remove-track') as HTMLButtonElement;
    expect(remove.disabled).toBe(true);
    expect(remove.getAttribute('data-tip')).toBe('Remove each param track');
  });

  it('the duration field: a typed value is one edit in display frames', () => {
    const docs = docsWith(gestureAsset());
    rerender(docs);
    const field = tid('timeline-duration');
    pointer(field, 'pointerdown', 10);
    pointer(field, 'pointerup', 10);
    const input = tid('timeline-duration') as HTMLInputElement;
    typeInto(input, '900');
    act(
      () => void input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
    );
    expect(timelineDoc(docs, 'a')!.duration).toBe(900 * 400);
  });

  it('a refused edit is shown in the panel', () => {
    const docs = docsWith(gestureAsset());
    const p = props(docs);
    const target = { ...p.edit!.target, apply: () => 'duration: refused' };
    act(() => root.render(<TimelineView {...p} edit={{ ...p.edit!, target }} />));
    const field = tid('timeline-duration');
    pointer(field, 'pointerdown', 10);
    pointer(field, 'pointerup', 10);
    const input = tid('timeline-duration') as HTMLInputElement;
    typeInto(input, '5');
    act(
      () => void input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
    );
    expect(timelineDoc(docs, 'a')!.duration).toBe(240_000);
    expect(tid('timeline-problem').textContent).toBe('duration: refused');
  });

  it('a NumberField drag that cannot open its transaction says why (RB2 L11)', () => {
    const docs = docsWith(gestureAsset());
    const p = props(docs);
    const target = { ...p.edit!.target, begin: () => false };
    act(() => root.render(<TimelineView {...p} edit={{ ...p.edit!, target }} />));
    const field = tid('timeline-duration');
    pointer(field, 'pointerdown', 10);
    pointer(field, 'pointermove', 60);
    pointer(field, 'pointerup', 60);
    expect(tid('timeline-problem').textContent).toBe('Cannot edit now (another edit is open)');
    expect(timelineDoc(docs, 'a')!.duration).toBe(240_000);
  });

  it('a timeline without tracks says how to add one (RB2 L12)', () => {
    const empty = gestureAsset();
    empty.tracks = [];
    rerender(docsWith(empty));
    expect(tid('timeline-no-tracks').textContent).toMatch(/\+ Track/);
    rerender(docsWith(gestureAsset()));
    expect(document.querySelector('[data-testid="timeline-no-tracks"]')).toBeNull();
  });

  it('the toolbar shows the save state unless saved (RB2, review M5)', () => {
    const docs = docsWith(gestureAsset());
    const p = props(docs);
    act(() => root.render(<TimelineView {...p} edit={{ ...p.edit!, saveStatus: 'saved' }} />));
    expect(document.querySelector('[data-testid="timeline-save-status"]')).toBeNull();
    act(() => root.render(<TimelineView {...p} edit={{ ...p.edit!, saveStatus: 'failed' }} />));
    expect(tid('timeline-save-status').textContent).toMatch(/Save failed/);
    act(() => root.render(<TimelineView {...p} edit={{ ...p.edit!, saveStatus: 'unsaved' }} />));
    expect(tid('timeline-save-status').textContent).toBe('Unsaved');
  });

  it('the bad-file banner offers Reload from disk', () => {
    const docs = docsWith(gestureAsset());
    const p = props(docs);
    let reloads = 0;
    const edit = {
      ...p.edit!,
      banner: { message: 'cannot read', problems: [], action: 'reload' as const },
      onReload: () => reloads++,
    };
    act(() => root.render(<TimelineView {...p} edit={edit} />));
    act(() => tid('timeline-reload').click());
    expect(reloads).toBe(1);
  });
});

/** AT4 (decision 0036 §2 / §3 / §7 / §9): `+ Track`, the rows' `+` and their pickers. */
describe('Timeline panel: adding tracks in two steps (DOM)', () => {
  const key = (el: Element, k: string) =>
    act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })));
  const has = (id: string) => document.querySelector(`[data-testid="${id}"]`) !== null;
  const ghost = (binding: string) => {
    const a = gestureAsset();
    a.tracks = [{ id: binding, kind: 'property', binding, clips: [] }];
    return a;
  };

  it('+ Track > Enter adds the selected entity as an empty row, then its picker adds a property', () => {
    const empty = gestureAsset();
    empty.tracks = [];
    const docs = docsWith(empty);
    rerender(docs);
    expect(tid('timeline-no-tracks').textContent).toMatch(
      /\+ Track adds an entity or a scene param/,
    );
    act(() => tid('timeline-add-track').click());
    // the Hierarchy selection is the active item: Enter adds it
    expect(tid('timeline-add-track-picker-item-entity:e1').hasAttribute('data-active')).toBe(true);
    key(tid('timeline-add-track-picker-search'), 'Enter');
    expect(timelineDoc(docs, 'a')!.tracks).toEqual([
      { id: 'Cam', kind: 'property', binding: 'Cam', clips: [] },
    ]);
    rerender(docs);
    expect(has('timeline-add-track-picker')).toBe(false);
    expect(tid('timeline-row-binding:Cam').hasAttribute('data-selected')).toBe(true);
    // the row's property picker is open, grouped like the Inspector
    expect(tid('timeline-prop-picker-item-pgroup:transform').textContent).toBe('Transform');
    act(() => tid('timeline-prop-picker-item-prop:transform.s').click());
    expect(has('timeline-prop-picker')).toBe(false);
    const added = timelineDoc(docs, 'a')!.tracks.find((t) => t.id === 'Cam.s');
    expect(added).toMatchObject({ kind: 'property', binding: 'Cam' });
  });

  it('Escape on the new row picker leaves the empty row', () => {
    const empty = gestureAsset();
    empty.tracks = [];
    const docs = docsWith(empty);
    rerender(docs);
    act(() => tid('timeline-add-track').click());
    key(tid('timeline-add-track-picker-search'), 'Enter');
    rerender(docs);
    key(tid('timeline-prop-picker-search'), 'Escape');
    expect(has('timeline-prop-picker')).toBe(false);
    expect(timelineDoc(docs, 'a')!.tracks.map((t) => t.id)).toEqual(['Cam']);
  });

  it('an entity already in the timeline is listed, disabled with the reason', () => {
    rerender(docsWith(gestureAsset()));
    act(() => tid('timeline-add-track').click());
    const item = tid('timeline-add-track-picker-item-entity:e1');
    expect(item.getAttribute('aria-disabled')).toBe('true');
    expect(item.getAttribute('aria-description')).toBe('Already in the timeline');
  });

  it('a scene param leaf adds the param track at once', () => {
    const docs = docsWith(gestureAsset());
    const p = props(docs);
    const tint = { id: 'grade.tint', type: 'float' as const, range: null, tuple: 0, value: 0.3 };
    act(() => root.render(<TimelineView {...p} edit={{ ...p.edit!, params: [tint] }} />));
    act(() => tid('timeline-add-track').click());
    act(() => tid('timeline-add-track-picker-item-params').click()); // expand Scene params
    act(() => tid('timeline-add-track-picker-item-param:grade.tint').click());
    const t = timelineDoc(docs, 'a')!.tracks.find(
      (x) => x.kind === 'param' && x.param === 'grade.tint',
    );
    expect(t).toBeDefined();
    expect(has('timeline-add-track-picker')).toBe(false);
  });

  it("a row's + opens its picker with taken properties disabled; Play keys the live value", async () => {
    const docs = docsWith(gestureAsset());
    const base = props(docs);
    const live = { ...cam, transform: { t: [1, 2, 3], r: [0, 0, 0], s: [7, 8, 9] } } as Entity;
    const edit: TimelineEdit = {
      ...base.edit!,
      readValues: (need) => {
        expect(need).toEqual({ entities: ['e1'], params: false });
        return Promise.resolve({ live: true, liveEntity: () => live, params: null });
      },
    };
    act(() => root.render(<TimelineView {...base} edit={edit} />));
    act(() => tid('timeline-plus-binding:Cam').click());
    expect(tid('timeline-row-binding:Cam').hasAttribute('data-selected')).toBe(true);
    const pos = tid('timeline-prop-picker-item-prop:transform.t');
    expect(pos.getAttribute('aria-disabled')).toBe('true');
    expect(pos.getAttribute('aria-description')).toBe('Already has a track');
    await act(async () => tid('timeline-prop-picker-item-prop:transform.s').click());
    const t = timelineDoc(docs, 'a')!.tracks.find((x) => x.id === 'Cam.s');
    const curves = t?.kind === 'property' ? t.clips[0]!.curves : [];
    expect(curves.map((c) => c.keys[0]!.value)).toEqual([7, 8, 9]);
  });

  it('an unresolved row: + disabled (Rebind first); Remove still drops its tracks by name', () => {
    const docs = docsWith(ghost('Ghost'));
    rerender(docs);
    const plus = tid('timeline-plus-binding:Ghost') as HTMLButtonElement;
    expect(plus.disabled).toBe(true);
    expect(plus.getAttribute('aria-label')).toMatch(/^Rebind first/);
    act(() => tid('timeline-row-binding:Ghost').click());
    act(() => tid('timeline-remove-track').click());
    expect(timelineDoc(docs, 'a')!.tracks).toEqual([]);
  });

  it('the row menu offers Add track…; the commands open both pickers; K on an empty row hints', () => {
    const docs = docsWith(ghost('Cam'));
    rerender(docs);
    const row = tid('timeline-row-binding:Cam');
    act(
      () =>
        void row.dispatchEvent(
          new MouseEvent('contextmenu', {
            bubbles: true,
            cancelable: true,
            clientX: 5,
            clientY: 5,
          }),
        ),
    );
    act(() => tid('timeline-rowmenu-add').click());
    expect(has('timeline-prop-picker')).toBe(true);
    key(tid('timeline-prop-picker-search'), 'Escape');
    const panel = getTimelinePanel()!;
    act(() => void panel.addTrack!());
    expect(has('timeline-add-track-picker')).toBe(true);
    key(tid('timeline-add-track-picker-search'), 'Escape');
    act(() => void panel.addTrackToRow!());
    expect(has('timeline-prop-picker')).toBe(true);
    key(tid('timeline-prop-picker-search'), 'Escape');
    act(() => void panel.addKey());
    expect(tid('timeline-problem').textContent).toBe('Select a property row to key');
  });
});

describe('Timeline panel: the + Track picker after an earlier use (RA1, review AT M1)', () => {
  const key = (el: Element, k: string) =>
    act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })));
  const ent = (id: string, name: string) => ({ ...cam, id, name }) as unknown as Entity;
  const ball = ent('e2', 'Ball');
  const sphere = ent('e3', 'Sphere');
  const three = { version: 8, entities: [cam, ball, sphere] } as unknown as Scene;
  const show = (docs: TimelineDocs, selected: Entity) => {
    const p = props(docs);
    act(() =>
      root.render(<TimelineView {...p} scene={three} edit={{ ...p.edit!, entity: selected }} />),
    );
  };
  const bindings = (docs: TimelineDocs) =>
    timelineDoc(docs, 'a')!.tracks.map((t) => (t.kind === 'param' ? t.param : t.binding));

  it('a pick clears the query: reselect, reopen, Enter adds the new selection', () => {
    const empty = gestureAsset();
    empty.tracks = [];
    const docs = docsWith(empty);
    show(docs, cam);
    act(() => tid('timeline-add-track').click());
    typeInto(tid('timeline-add-track-picker-search') as HTMLInputElement, 'ball');
    key(tid('timeline-add-track-picker-search'), 'Enter');
    expect(bindings(docs)).toEqual(['Ball']);
    show(docs, sphere);
    key(tid('timeline-prop-picker-search'), 'Escape');
    act(() => tid('timeline-add-track').click());
    expect((tid('timeline-add-track-picker-search') as HTMLInputElement).value).toBe('');
    expect(tid('timeline-add-track-picker-item-entity:e3').hasAttribute('data-active')).toBe(true);
    key(tid('timeline-add-track-picker-search'), 'Enter');
    expect(bindings(docs)).toEqual(['Ball', 'Sphere']);
  });

  it('a collapsed Entities group opens again when there is a selection', () => {
    const empty = gestureAsset();
    empty.tracks = [];
    const docs = docsWith(empty);
    show(docs, cam);
    act(() => tid('timeline-add-track').click());
    act(() => tid('timeline-add-track-picker-item-entities').click()); // collapse
    expect(document.querySelector('[data-testid="timeline-add-track-picker-item-entity:e1"]')).toBe(
      null,
    );
    key(tid('timeline-add-track-picker-search'), 'Escape');
    show(docs, sphere);
    act(() => tid('timeline-add-track').click());
    expect(tid('timeline-add-track-picker-item-entity:e3').hasAttribute('data-active')).toBe(true);
    key(tid('timeline-add-track-picker-search'), 'Enter');
    expect(bindings(docs)).toEqual(['Sphere']);
  });
});

describe('Timeline panel: row pickers follow their row (RA1, review AT C1 / C5)', () => {
  const has = (id: string) => document.querySelector(`[data-testid="${id}"]`) !== null;
  const down = (el: Element) =>
    act(() => void el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })));

  it('a row picker whose row goes is dropped: it does not come back with the row', () => {
    const docs = docsWith(gestureAsset());
    rerender(docs);
    act(() => tid('timeline-plus-binding:Cam').click());
    expect(has('timeline-prop-picker')).toBe(true);
    const camTracks = timelineDoc(docs, 'a')!.tracks.filter((t) => t.kind !== 'param');
    const target = docsEditTarget(docs, 'a');
    // an agent removes the binding's tracks
    act(() => {
      target.apply(
        camTracks.map((t) => ({ op: 'remove', path: ['tracks', t.id] })),
        'agent remove',
      );
    });
    rerender(docs);
    expect(has('timeline-prop-picker')).toBe(false);
    // ... and adds them back
    act(() => {
      target.apply(
        camTracks.map((t) => ({ op: 'insert', path: ['tracks'], value: t })),
        'agent add',
      );
    });
    rerender(docs);
    expect(has('timeline-row-binding:Cam')).toBe(true);
    expect(has('timeline-prop-picker')).toBe(false);
  });

  it("a second press on a row's + closes its picker", () => {
    const docs = docsWith(gestureAsset());
    rerender(docs);
    const plus = tid('timeline-plus-binding:Cam');
    down(plus);
    act(() => plus.click());
    expect(has('timeline-prop-picker')).toBe(true);
    down(plus);
    act(() => plus.click());
    expect(has('timeline-prop-picker')).toBe(false);
  });
});
