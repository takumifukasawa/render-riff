import { describe, expect, it } from 'vitest';
import { gestureAsset, TPF } from './gesture-fixtures';
import {
  EMPTY_SELECTION,
  keysInRect,
  marqueeSelection,
  NO_MODS,
  planPress,
  pruneSelection,
  selectedKeyDrawIds,
  selectMods,
  type PanelSelection,
} from './edit-selection';
import type { KeyRef } from './gesture-refs';
import { buildRows, flattenRows, hitTest, type FlatRow, type Viewport } from './view-model';

/** TB7b (decision 0029 §7): what a press on the lanes selects and drags. */

const asset = gestureAsset();
const rowsOf = (collapsed: string[] = []): FlatRow[] =>
  flattenRows(buildRows({ asset, scene: null, declaredParams: null }), new Set(collapsed));
/** 1 px per 100 ticks (a frame = 4 px). */
const vp: Viewport = { originTick: 0, pxPerTick: 0.01 };
const ROW = 20;
const rowIndex = (rows: FlatRow[], id: string) => rows.findIndex((r) => r.row.id === id);
const at = (rows: FlatRow[], id: string, tick: number, band = 0.75) =>
  hitTest({
    rows,
    viewport: vp,
    rowHeight: ROW,
    x: tick * vp.pxPerTick,
    y: (rowIndex(rows, id) + band) * ROW,
  });
const kx = (tick: number): KeyRef => ({
  trackId: 'mv',
  clipId: 'c1',
  curve: 'transform.t:0',
  tick,
});
const SHIFT = { shift: true, toggle: false };
const CMD = { shift: false, toggle: true };
const X_ROW = 'binding:Cam/prop:transform.t/ch:0';
const POS_ROW = 'binding:Cam/prop:transform.t';
describe('timeline press planning', () => {
  it('a plain press on a key selects it alone and drags it', () => {
    const rows = rowsOf();
    const plan = planPress(asset, at(rows, X_ROW, 4400), { keys: [kx(0)], clips: [] }, NO_MODS);
    expect(plan.kind).toBe('drag');
    if (plan.kind !== 'drag') return;
    expect(plan.selection.keys).toEqual([kx(400)]);
    expect(plan.spec).toEqual({ kind: 'key-move', anchor: kx(400) });
  });

  it('a press on a selected key keeps the selection (the drag moves all of it)', () => {
    const rows = rowsOf();
    const sel: PanelSelection = { keys: [kx(0), kx(400)], clips: [] };
    const plan = planPress(asset, at(rows, X_ROW, 4400), sel, NO_MODS);
    expect(plan.kind === 'drag' && plan.selection).toBe(sel);
  });

  it('Shift adds, Cmd toggles; a toggle that removes starts no drag', () => {
    const rows = rowsOf();
    const sel: PanelSelection = { keys: [kx(0)], clips: [] };
    const add = planPress(asset, at(rows, X_ROW, 4400), sel, SHIFT);
    expect(add.kind === 'drag' && add.selection.keys).toEqual([kx(0), kx(400)]);
    const off = planPress(asset, at(rows, X_ROW, 4000), sel, CMD);
    expect(off).toEqual({ kind: 'select', selection: { keys: [], clips: [] } });
    const on = planPress(asset, at(rows, X_ROW, 4800), sel, CMD);
    expect(on.kind === 'drag' && on.selection.keys).toEqual([kx(0), kx(800)]);
  });

  it('a key on a collapsed row stands for every key of the row at that tick', () => {
    const rows = rowsOf(['binding:Cam/prop:transform.t']);
    const plan = planPress(
      asset,
      at(rows, 'binding:Cam/prop:transform.t', 4400),
      EMPTY_SELECTION,
      NO_MODS,
    );
    expect(plan.kind === 'drag' && plan.selection.keys).toEqual([
      kx(400),
      { trackId: 'mv', clipId: 'c1', curve: 'transform.t:1', tick: 400 },
    ]);
  });

  it('CE2: clip body / edge / ease handle (on the property row) select the clip and start move / resize / ease', () => {
    const rows = rowsOf();
    // a press on the channel row's tint is no clip gesture: a marquee
    expect(planPress(asset, at(rows, X_ROW, 6000), EMPTY_SELECTION, NO_MODS)).toEqual({
      kind: 'marquee',
      base: EMPTY_SELECTION,
    });
    const body = planPress(asset, at(rows, POS_ROW, 6000), EMPTY_SELECTION, NO_MODS);
    expect(body.kind === 'drag' && body.spec).toEqual({
      kind: 'clip-move',
      clip: { trackId: 'mv', clipId: 'c1' },
    });
    expect(body.kind === 'drag' && body.selection).toEqual({
      keys: [],
      clips: [{ trackId: 'mv', clipId: 'c1' }],
    });
    const edge = planPress(asset, at(rows, POS_ROW, 24000), EMPTY_SELECTION, NO_MODS);
    expect(edge.kind === 'drag' && edge.spec).toMatchObject({ kind: 'clip-resize', side: 'end' });
    const ease = planPress(asset, at(rows, POS_ROW, 4800, 0.2), EMPTY_SELECTION, NO_MODS);
    // the property row has no keys while expanded: 4800 is the in handle (it was a key on the channel row)
    expect(ease.kind === 'drag' && ease.spec).toMatchObject({ kind: 'ease', side: 'in' });
    const zoomed = hitTest({
      rows,
      viewport: { originTick: 0, pxPerTick: 0.05 },
      rowHeight: ROW,
      x: 11600 * 0.05,
      y: (rowIndex(rows, POS_ROW) + 0.2) * ROW,
    });
    const out = planPress(asset, zoomed, EMPTY_SELECTION, NO_MODS);
    expect(out.kind === 'drag' && out.spec).toMatchObject({ kind: 'ease', side: 'out' });
  });

  it('UX5: Alt on a clip edge starts an ease drag of that side (also from 0); no Alt resizes', () => {
    const rows = rowsOf();
    const ALT = { shift: false, toggle: false, alt: true };
    const end = planPress(asset, at(rows, POS_ROW, 24000), EMPTY_SELECTION, ALT);
    expect(end.kind === 'drag' && end.spec).toEqual({
      kind: 'ease',
      clip: { trackId: 'mv', clipId: 'c2' },
      side: 'out',
    });
    expect(end.kind === 'drag' && end.label).toBe('Clip ease');
    const start = planPress(asset, at(rows, POS_ROW, 4000), EMPTY_SELECTION, ALT);
    expect(start.kind === 'drag' && start.spec).toMatchObject({ kind: 'ease', side: 'in' });
    const plain = planPress(asset, at(rows, POS_ROW, 4000), EMPTY_SELECTION, NO_MODS);
    expect(plain.kind === 'drag' && plain.spec).toMatchObject({
      kind: 'clip-resize',
      side: 'start',
    });
    expect(
      selectMods({ shiftKey: false, metaKey: false, ctrlKey: false, altKey: true }, true).alt,
    ).toBe(true);
  });

  it('an empty lane starts a marquee: plain from nothing, Shift / Cmd from the selection', () => {
    const rows = rowsOf();
    const sel: PanelSelection = { keys: [kx(0)], clips: [] };
    expect(planPress(asset, at(rows, X_ROW, 16000), sel, NO_MODS)).toEqual({
      kind: 'marquee',
      base: EMPTY_SELECTION,
    });
    expect(planPress(asset, at(rows, X_ROW, 16000), sel, SHIFT)).toEqual({
      kind: 'marquee',
      base: sel,
    });
  });

  it('selectMods: Cmd toggles on macOS, Ctrl elsewhere', () => {
    expect(selectMods({ shiftKey: false, metaKey: true, ctrlKey: false }, true).toggle).toBe(true);
    expect(selectMods({ shiftKey: false, metaKey: true, ctrlKey: false }, false).toggle).toBe(
      false,
    );
    expect(selectMods({ shiftKey: false, metaKey: false, ctrlKey: true }, false).toggle).toBe(true);
  });
});

describe('timeline marquee and selection upkeep', () => {
  it('keysInRect finds the keys drawn inside the rectangle', () => {
    const rows = rowsOf();
    const i = rowIndex(rows, X_ROW);
    const refs = keysInRect(asset, rows, vp, ROW, {
      x0: 39,
      y0: i * ROW + 2,
      x1: 49,
      y1: i * ROW + 10,
    });
    expect(refs).toEqual([kx(0), kx(400), kx(800)]);
  });

  it('marqueeSelection replaces, adds (Shift) or toggles (Cmd)', () => {
    const base: PanelSelection = { keys: [kx(0)], clips: [{ trackId: 'mv', clipId: 'c2' }] };
    expect(marqueeSelection(base, [kx(400)], NO_MODS)).toEqual({ keys: [kx(400)], clips: [] });
    expect(marqueeSelection(base, [kx(0), kx(400)], SHIFT).keys).toEqual([kx(0), kx(400)]);
    expect(marqueeSelection(base, [kx(0), kx(400)], CMD).keys).toEqual([kx(400)]);
  });

  it('pruneSelection keeps refs that still exist (and the object when nothing dropped)', () => {
    const sel: PanelSelection = { keys: [kx(0)], clips: [{ trackId: 'mv', clipId: 'c1' }] };
    expect(pruneSelection(asset, sel)).toBe(sel);
    const gone: PanelSelection = {
      keys: [kx(0), kx(123)],
      clips: [{ trackId: 'mv', clipId: 'zz' }],
    };
    expect(pruneSelection(asset, gone)).toEqual({ keys: [kx(0)], clips: [] });
  });

  it('selectedKeyDrawIds use absolute ticks (as the drawn keys)', () => {
    const ids = selectedKeyDrawIds(asset, { keys: [kx(400)], clips: [] });
    expect([...ids]).toEqual([`mv/c1/transform.t:0/${4000 + 400}`]);
    expect(TPF).toBe(400);
  });
});
