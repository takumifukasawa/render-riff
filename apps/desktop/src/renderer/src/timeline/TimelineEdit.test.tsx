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
import { gestureAsset } from './gesture-fixtures';
import { TimelineView, type TimelineEdit, type TimelineViewProps } from './TimelinePanel';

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
const scene = { version: 7, entities: [cam] } as unknown as Scene;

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

  it('Remove drops the selected row tracks; + Track adds one from the selected entity', () => {
    const docs = docsWith(gestureAsset());
    rerender(docs);
    act(() => tid('timeline-row-param:p1').click());
    act(() => tid('timeline-remove-track').click());
    expect(timelineDoc(docs, 'a')!.tracks.map((t) => t.id)).toEqual(['mv', 'act']);
    rerender(docs);
    act(() => tid('timeline-add-track').click());
    act(() => tid('timeline-add-transform.s').click());
    const added = timelineDoc(docs, 'a')!.tracks.find((t) => t.id === 'Cam.s');
    expect(added).toMatchObject({ kind: 'property', binding: 'Cam' });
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
