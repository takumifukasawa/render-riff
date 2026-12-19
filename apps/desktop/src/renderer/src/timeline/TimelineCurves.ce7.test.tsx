// @vitest-environment jsdom
// TS09b: the editor-only assertions of e2e/timeline-curves.spec.ts (CE7 a / b / UX3 / UX5), moved to
// jsdom with the same fixture and the real timeline edit commands. What stays e2e: the Dope hit
// path on the real lane layout (key menu, Add key here, Delete key), the marquee box geometry,
// K / Record with the output's playhead, and the output frame budget / Play draw counts.
import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { KEYMAP } from '../commands/keymap';
import {
  mountCurvesPanel,
  keysOf,
  ROW_POS,
  ROW_X,
  TPF,
  TRACK,
  CLIP,
  type CurvesPanel,
} from './test-support/ts09b-curves-panel';

let p: CurvesPanel | null = null;
afterEach(() => {
  p?.unmount();
  p = null;
});
const mount = () => (p = mountCurvesPanel());

const keyRef = (curve: string, frame: number) => ({
  track: TRACK,
  clip: CLIP,
  curve,
  tick: frame * TPF,
});
const bound = (key: string, command: string) =>
  KEYMAP.some((e) => e.key === key && e.command === command && e.scope === 'timeline');

describe('timeline curves (moved from e2e/timeline-curves.spec.ts)', () => {
  it('toggle keeps the key selection; F / A frame; a handle drag gives user + tangent and one undo step', async () => {
    const c = mount();
    expect(c.mode()).toBe('dope');
    act(() => c.tid(ROW_X).click());
    c.setMode('curves');
    expect(c.mode()).toBe('curves');
    expect(c.has('timeline-curves')).toBe(true);
    expect(c.has(`timeline-curve-swatch-${TRACK}/transform.t:0`)).toBe(true);

    // select the middle key of x with a click
    let k = c.px(60 * TPF, 0.5);
    c.mouse('pointerdown', k.x, k.y);
    c.mouse('pointerup', k.x, k.y);
    expect(c.tid('timeline-detail-tangent-mode').dataset.value).toBe('auto');
    // the toggle keeps it
    c.setMode('dope');
    c.setMode('curves');
    expect(c.tid('timeline-detail-tangent-mode').dataset.value).toBe('auto');

    // A frames every shown curve, Alt + wheel zooms the values, F frames the selection
    expect(bound('A', 'timeline.frameAllCurves')).toBe(true);
    expect(bound('F', 'timeline.frameSelection')).toBe(true);
    const A = () => act(() => void c.run('timeline.frameAllCurves'));
    const F = () => act(() => void c.run('timeline.frameSelection'));
    await A();
    const framedAll = c.scale().pxPerValue;
    c.mouse('wheel', 400, 150, { altKey: true, deltaY: -300 } as WheelEventInit);
    expect(c.scale().pxPerValue).not.toBeCloseTo(framedAll, 1);
    await A();
    expect(c.scale().pxPerValue).toBeCloseTo(framedAll, 1);
    await F();
    expect(c.scale().pxPerValue).not.toBeCloseTo(framedAll, 1);
    await A();
    expect(c.scale().pxPerValue).toBeCloseTo(framedAll, 1);

    // handle drag: the out handle of the (auto, slope 0) middle key, up 40 px
    const before = c.asset();
    const s = c.scale();
    k = c.px(60 * TPF, 0.5);
    const near = (120 * TPF - 60 * TPF) * s.pxPerTick;
    const h = { x: k.x + (near < 96 ? near / 2 : 48), y: k.y };
    c.mouse('pointerdown', h.x, h.y);
    c.mouse('pointermove', h.x + 6, h.y - 20);
    c.runFrames();
    c.mouse('pointermove', h.x + 6, h.y - 40);
    c.runFrames();
    c.mouse('pointerup', h.x + 6, h.y - 40);
    c.runFrames();
    const dragged = keysOf(c.asset(), 0)[1]!;
    expect(dragged.tangentMode).toBe('user');
    expect(dragged.tangent).toBeGreaterThan(0);
    expect(dragged.tick).toBe(60 * TPF);
    expect(dragged.value).toBe(0.5);
    expect(c.tid('timeline-detail-tangent-mode').dataset.value).toBe('user');
    // one undo step (Mod+Z) restores the file exactly
    expect(bound('Mod+Z', 'timeline.undo')).toBe(true);
    await act(() => void c.run('timeline.undo'));
    expect(keysOf(c.asset(), 0)[1]!.tangentMode).toBeUndefined();
    expect(c.asset()).toEqual(before);

    // command parity of the view commands: toggleCurves through commands.run flips the view
    await act(() => void c.run('timeline.toggleCurves'));
    expect(c.mode()).toBe('dope');
    await act(() => void c.run('timeline.toggleCurves'));
    expect(c.mode()).toBe('curves');
  });

  it('the key menu (right-click in Curves) gives the same file as commands.run', async () => {
    const c = mount();
    const base = c.asset();
    const menu = () => document.querySelector('[data-testid="timeline-key-menu"]');
    const undo = () => act(() => void c.run('timeline.undo'));
    act(() => c.tid(ROW_X).click());
    c.setMode('curves');

    // flat on the middle key of x
    let k = c.px(60 * TPF, 0.5);
    c.mouse('contextmenu', k.x, k.y);
    expect(menu()).not.toBeNull();
    act(() => c.tid('timeline-key-menu-flat').click());
    expect(keysOf(c.asset(), 0)[1]!.tangentMode).toBe('user');
    const viaMenuFlat = c.asset();
    expect(keysOf(viaMenuFlat, 0)[1]!.tangent).toBe(0);
    await undo();
    expect(c.asset()).toEqual(base);
    await c.run('timeline.setTangentMode', { mode: 'flat', keys: [keyRef('transform.t:0', 60)] });
    expect(c.asset()).toEqual(viaMenuFlat);
    await undo();
    expect(c.asset()).toEqual(base);

    // linear through the menu = setInterpolation
    k = c.px(60 * TPF, 0.5);
    c.mouse('contextmenu', k.x, k.y);
    act(() => c.tid('timeline-key-menu-linear').click());
    expect(keysOf(c.asset(), 0)[1]!.interpolation).toBe('linear');
    const viaMenuLinear = c.asset();
    await undo();
    expect(c.asset()).toEqual(base);
    await c.run('timeline.setInterpolation', {
      interpolation: 'linear',
      keys: [keyRef('transform.t:0', 60)],
    });
    expect(c.asset()).toEqual(viaMenuLinear);
    await undo();
    expect(c.asset()).toEqual(base);
  });

  it('UX3 double-click in Curves and right-click "Add key here" in Curves add one shape-kept key each, one undo step', async () => {
    const c = mount();
    const base = c.asset();
    const frames = () => keysOf(c.asset(), 0).map((k) => Math.round(k.tick / TPF));
    const near = (list: number[], f: number) => list.some((x) => Math.abs(x - f) <= 1);
    const undo = () => act(() => void c.run('timeline.undo'));
    act(() => c.tid(ROW_X).click());
    c.setMode('curves');
    const h = 300; // the stubbed canvas height

    // double-click on empty space with one curve shown keys that curve at that frame
    let at = c.px(30 * TPF, 0);
    c.mouse('dblclick', at.x, h * 0.1);
    expect(near(frames(), 30)).toBe(true);
    expect(frames()).toHaveLength(4);
    await undo();
    expect(c.asset()).toEqual(base);

    // right-click on empty space -> Add key here (no Paste)
    at = c.px(90 * TPF, 0);
    c.mouse('contextmenu', at.x, h * 0.1);
    expect(c.has('timeline-keypoint-menu')).toBe(true);
    expect(c.tid('timeline-keypoint-menu').querySelectorAll('[role="menuitem"]')).toHaveLength(1);
    act(() => c.tid('timeline-keypoint-menu-add').click());
    expect(near(frames(), 90)).toBe(true);
    expect(frames()).toHaveLength(4);
    await undo();
    expect(c.asset()).toEqual(base);
  });

  it('UX5 double-click near the second of two curves keys that curve', () => {
    const c = mount();
    const frames = (ch: number) => keysOf(c.asset(), ch).map((k) => Math.round(k.tick / TPF));
    act(() => c.tid(ROW_POS).click());
    c.setMode('curves');
    // the Position row shows x / y / z; at frame 90 y is ~0.5 while x and z are negative
    const at = c.px(90 * TPF, 0.6);
    c.mouse('dblclick', at.x, at.y);
    expect(frames(1).some((f) => Math.abs(f - 90) <= 1)).toBe(true);
    expect(frames(0)).toHaveLength(3);
    expect(frames(2)).toHaveLength(3);
  });
});
