import { describe, expect, it } from 'vitest';
import {
  clampViewport,
  frameAll,
  pxPerFrame,
  rulerTicks,
  keyFrameTick,
  lastFrameTick,
  scrollByPx,
  shownFrameTick,
  snapToDisplayFrame,
  frameSnap,
  snapEditTick,
  tickToX,
  visibleFrameRange,
  visibleTickRange,
  xToTick,
  zoomAround,
  type Viewport,
} from './view-model-time';

const TPF = 400; // 24000 ticks/s at 60 fps
const vp = (originTick = 0, ppf = 10): Viewport => ({ originTick, pxPerTick: ppf / TPF });

describe('tick <-> x', () => {
  it('maps with scroll and zoom and round-trips', () => {
    const v = vp(4000, 10);
    expect(tickToX(v, 4000)).toBe(0);
    expect(tickToX(v, 4400)).toBeCloseTo(10);
    expect(xToTick(v, 10)).toBeCloseTo(4400);
    expect(xToTick(v, tickToX(v, 12345))).toBeCloseTo(12345);
    expect(pxPerFrame(v, TPF)).toBeCloseTo(10);
  });
  it('visible ranges', () => {
    const v = vp(4000, 10);
    expect(visibleTickRange(v, 100)).toEqual({ start: 4000, end: 8000 });
    expect(visibleFrameRange(v, 105, TPF)).toEqual({ first: 10, last: 21 });
  });
});

describe('snapping', () => {
  it('snaps to the nearest display frame', () => {
    expect(snapToDisplayFrame(199, TPF)).toBe(0);
    expect(snapToDisplayFrame(201, TPF)).toBe(400);
    expect(snapToDisplayFrame(-201, TPF)).toBe(-400);
  });

  // CA0 (decision 0037 §4.5): every editing snap goes through one function and a snap target
  it('snapEditTick with the frame target equals snapToDisplayFrame', () => {
    const target = frameSnap(TPF);
    expect(target).toEqual({ unit: 'frames', ticksPerFrame: TPF });
    for (const tick of [0, 1, 199, 200, 201, 399, 400, 401, -1, -199, -200, -201, 12345, -98765.5])
      expect(snapEditTick(tick, target)).toBe(snapToDisplayFrame(tick, TPF));
  });

  it('snapEditTick keeps a tick already on a frame and rounds ties up', () => {
    const target = frameSnap(TPF);
    expect(snapEditTick(800, target)).toBe(800);
    expect(snapEditTick(200, target)).toBe(400);
    expect(snapEditTick(-200, target)).toBe(-0);
    // a frame rate that does not divide the resolution (24000 / 29.97 fps ~ 800.8 ticks)
    const ntsc = frameSnap(24000 / (30000 / 1001));
    expect(snapEditTick(801, ntsc)).toBeCloseTo(800.8, 9);
  });
});

describe('zoom / scroll', () => {
  it('zoomAround keeps the tick under the anchor fixed', () => {
    const v = vp(4000, 10);
    const anchor = 37;
    const before = xToTick(v, anchor);
    const z = zoomAround(v, 2, anchor, TPF);
    expect(pxPerFrame(z, TPF)).toBeCloseTo(20);
    expect(xToTick(z, anchor)).toBeCloseTo(before);
  });
  it('clamps zoom', () => {
    const z = zoomAround(vp(0, 10), 1e9, 0, TPF);
    expect(pxPerFrame(z, TPF)).toBeLessThanOrEqual(400);
    const o = zoomAround(vp(0, 10), 1e-9, 0, TPF);
    expect(pxPerFrame(o, TPF)).toBeGreaterThanOrEqual(0.01);
  });
  it('scrollByPx moves the origin', () => {
    const s = scrollByPx(vp(0, 10), 40);
    expect(s.originTick).toBeCloseTo(1600);
  });
  it('frameAll starts at frame 0 and leaves the margin after the end (TP1)', () => {
    const v = frameAll(240_000, 600, TPF, 20);
    expect(tickToX(v, 0)).toBeCloseTo(0);
    expect(tickToX(v, 240_000)).toBeCloseTo(580);
  });
});

describe('rulerTicks', () => {
  const frames = (ppf: number, w = 800) =>
    rulerTicks(vp(0, ppf), w, TPF, { num: 60, den: 1 }).filter((t) => t.major);
  it('labels stay at least 60 px apart at any zoom', () => {
    for (const ppf of [0.01, 0.1, 1, 3, 10, 40, 400]) {
      const maj = frames(ppf, 4000);
      for (let i = 1; i < maj.length; i++)
        expect(maj[i]!.x - maj[i - 1]!.x).toBeGreaterThanOrEqual(60 - 1e-6);
    }
  });
  it('uses every frame at high zoom and covers the visible range', () => {
    const all = rulerTicks(vp(0, 400), 800, TPF, { num: 60, den: 1 });
    expect(all.some((t) => t.major && t.frame === 1)).toBe(true);
    expect(all[0]!.x).toBeGreaterThanOrEqual(-1e-6);
    expect(all.at(-1)!.x).toBeLessThanOrEqual(800 + 1e-6);
  });
  it('adds minor ticks that are not too dense', () => {
    const all = rulerTicks(vp(0, 3), 800, TPF, { num: 60, den: 1 });
    const minors = all.filter((t) => !t.major);
    expect(minors.length).toBeGreaterThan(0);
    const xs = all.map((t) => t.x);
    for (let i = 1; i < xs.length; i++)
      expect(xs[i]! - xs[i - 1]!).toBeGreaterThanOrEqual(6 - 1e-6);
  });
  it('is aligned to seconds when the step is a second or more', () => {
    const maj = frames(0.5, 4000);
    for (const t of maj) expect(t.frame % 60).toBe(0);
  });
  it('handles a scrolled origin', () => {
    const t = rulerTicks(vp(4000, 10), 100, TPF, { num: 60, den: 1 });
    expect(t.every((x) => x.tick >= 4000 && x.tick <= 8000)).toBe(true);
  });
});

describe('clampViewport (RB2 L9, TP1: never below frame 0)', () => {
  const v = (originTick: number): Viewport => ({ originTick, pxPerTick: 0.01 });
  it('keeps at least the margin of [0, duration] in view and never shows negative ticks', () => {
    // 800 px, 20 px margin: origin in [0, 10000 - 20 / 0.01]
    expect(clampViewport(scrollByPx(v(0), 1e9), 10_000, 800).originTick).toBe(8000);
    expect(clampViewport(scrollByPx(v(0), -1e9), 10_000, 800).originTick).toBe(0);
    expect(clampViewport(v(-5), 10_000, 800).originTick).toBe(0);
  });
  it('leaves a viewport in range as it is; a width of 0 only takes the lower bound', () => {
    const a = v(500);
    expect(clampViewport(a, 10_000, 800)).toBe(a);
    const far = v(1e9);
    expect(clampViewport(far, 10_000, 0)).toBe(far);
    expect(clampViewport(v(-300), 10_000, 0).originTick).toBe(0);
  });
  it('a zoom out near the left edge keeps the left edge at frame 0, no negative ruler frames', () => {
    const z = clampViewport(zoomAround(v(100), 0.1, 400, TPF), 10_000, 800);
    expect(z.originTick).toBe(0);
    expect(visibleFrameRange(z, 800, TPF).first).toBe(0);
  });
  it('a zoom in keeps the tick under the anchor when the origin stays in range', () => {
    const a = v(2000);
    const z = clampViewport(zoomAround(a, 2, 300, TPF), 1_000_000, 800);
    expect(xToTick(z, 300)).toBeCloseTo(xToTick(a, 300));
  });
});

describe('TBR1 D1: the frame the picture shows (K and Record)', () => {
  it('subFrame takes the nearest frame, frameLocked the frame holding the tick', () => {
    expect(shownFrameTick(TPF + 199, TPF, 'subFrame')).toBe(TPF);
    expect(shownFrameTick(TPF + 200, TPF, 'subFrame')).toBe(2 * TPF);
    expect(shownFrameTick(2 * TPF - 1, TPF, 'frameLocked')).toBe(TPF);
    expect(shownFrameTick(2 * TPF, TPF, 'frameLocked')).toBe(2 * TPF);
  });

  it('a key tick is clamped to [0, the last frame]', () => {
    const asset = { duration: 10 * TPF, evaluation: 'subFrame' as const };
    expect(keyFrameTick(asset, 10 * TPF, TPF)).toBe(9 * TPF);
    expect(keyFrameTick(asset, 9 * TPF + 300, TPF)).toBe(9 * TPF);
    expect(keyFrameTick(asset, -50, TPF)).toBe(0);
    expect(keyFrameTick({ ...asset, evaluation: 'frameLocked' }, 3 * TPF + 399, TPF)).toBe(3 * TPF);
    // a duration off the frame grid: the last frame START inside the timeline
    expect(keyFrameTick({ duration: 2.5 * TPF, evaluation: 'subFrame' }, 9 * TPF, TPF)).toBe(
      2 * TPF,
    );
    expect(lastFrameTick(TPF / 2, TPF)).toBe(0);
  });
});

// ---- CA6: beats snap, bounds, K, ruler and lane grid (decision 0037 §4) -------------------------

import {
  barBeatText,
  beatRulerTicks,
  beatSnap,
  keyEditTick,
  laneGridLines,
  snapEditTickInward,
} from './view-model-time';

const RES = 24000;
describe('beats snap target', () => {
  // 120 BPM at 24000 = 12000 ticks per beat, 3000 per quarter
  const t = beatSnap({ bpm: 120 }, RES, TPF);
  it('snaps to the nearest quarter beat and keeps an off-frame tick', () => {
    expect(snapEditTick(1499, t)).toBe(0);
    expect(snapEditTick(1501, t)).toBe(3000);
    expect(snapEditTick(3000, t)).toBe(3000); // 7.5 frames: off-frame, kept
    expect(snapEditTick(snapEditTick(7777, t), t)).toBe(snapEditTick(7777, t));
  });
  it('rounds grids that do not divide the resolution (128, 174, 99.5 BPM)', () => {
    for (const bpm of [128, 174, 99.5]) {
      const s = beatSnap({ bpm }, RES, TPF);
      const q = (60 / bpm / 4) * RES;
      for (let k = 0; k < 40; k++) {
        const x = snapEditTick(k * q + 3, s);
        expect(Math.abs(x - k * q)).toBeLessThanOrEqual(0.5);
      }
    }
  });
  it('honours offset and the grid before it', () => {
    const s = beatSnap({ bpm: 120, offset: 1000 }, RES, TPF);
    expect(snapEditTick(1000, s)).toBe(1000);
    expect(snapEditTick(-1900, s)).toBe(-2000);
  });
  it('inward bounds land on the grid, frames and beats', () => {
    expect(snapEditTickInward(401, frameSnap(TPF), 1)).toBe(800);
    expect(snapEditTickInward(401, frameSnap(TPF), -1)).toBe(400);
    expect(snapEditTickInward(3001, t, 1)).toBe(6000);
    expect(snapEditTickInward(3001, t, -1)).toBe(3000);
    expect(snapEditTickInward(3000, t, 1)).toBe(3000);
    expect(snapEditTickInward(3000, t, -1)).toBe(3000);
  });
  it('K: beats snap the playhead and clamp; frames keep the shown-frame rule', () => {
    const asset = { duration: 24000, evaluation: 'subFrame' as const };
    expect(keyEditTick(asset, 3100, t)).toBe(3000);
    expect(keyEditTick(asset, 99999, t)).toBe(lastFrameTick(24000, TPF));
    expect(keyEditTick(asset, 3100, frameSnap(TPF))).toBe(keyFrameTick(asset, 3100, TPF));
  });
});

describe('beat ruler and lane grid', () => {
  const tempo = { bpm: 120, beatsPerBar: 4 };
  const res = RES;
  // 12000 ticks per beat; 100 px per beat
  const v: Viewport = { originTick: 0, pxPerTick: 100 / 12000 };
  it('labels bars 1.. and beats as bar.beat, one tick per beat', () => {
    const ticks = beatRulerTicks(v, 900, tempo, res);
    expect(ticks.slice(0, 5).map((k) => [k.tick, k.label])).toEqual([
      [0, '1'],
      [12000, '1.2'],
      [24000, '1.3'],
      [36000, '1.4'],
      [48000, '2'],
    ]);
    expect(ticks.every((k) => k.major)).toBe(true); // 100 px beats are labelled
  });
  it('zoomed out: labels on bars, doubling when bars are close', () => {
    const far: Viewport = { originTick: 0, pxPerTick: 10 / 12000 }; // 10 px per beat, 40 per bar
    const ticks = beatRulerTicks(far, 1000, tempo, res);
    const labelled = ticks.filter((k) => k.label !== null);
    expect(labelled.map((k) => k.label).slice(0, 3)).toEqual(['1', '3', '5']); // 80 px apart
    expect(ticks.length).toBeGreaterThan(labelled.length); // beats stay as minor ticks
  });
  it('the grid continues before offset with bars 0, -1', () => {
    const t2 = { bpm: 120, beatsPerBar: 4, offset: 48000 };
    const w: Viewport = { originTick: 0, pxPerTick: 100 / 12000 };
    const ticks = beatRulerTicks(w, 900, t2, res);
    expect(ticks[0]).toMatchObject({ tick: 0, bar: 0, beat: 1 });
    expect(ticks.find((k) => k.tick === 48000)?.label).toBe('1');
    expect(ticks.find((k) => k.tick === 36000)).toMatchObject({ bar: 0, beat: 4, label: '0.4' });
  });
  it('lane grid: bar lines and faint beat lines, thinned by zoom', () => {
    const g = laneGridLines(v, 900, tempo, res);
    expect(g.bars.slice(0, 2)).toEqual([0, 48000]);
    expect(g.beats.slice(0, 4)).toEqual([12000, 24000, 36000, 60000]);
    const far: Viewport = { originTick: 0, pxPerTick: 2 / 12000 }; // 2 px per beat: no beat lines
    const g2 = laneGridLines(far, 1000, tempo, res);
    expect(g2.beats).toEqual([]);
    expect(g2.bars.slice(0, 3)).toEqual([0, 96000, 192000]); // 8 px per bar -> every 2nd
  });
  it('text: bar.beat of a tick', () => {
    expect(barBeatText(tempo, res, 36000)).toBe('1.4');
    expect(barBeatText({ bpm: 120, offset: 48000 }, res, 0)).toBe('0.1');
  });
});
