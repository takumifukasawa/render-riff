import type { TimelineAsset } from '@render-riff/timeline';
import { describe, expect, it } from 'vitest';
import {
  addClipInGap,
  copyClip,
  duplicateClip,
  loopDefaultTicks,
  pasteClip,
  setClipLoop,
  setClipSpeed,
  splitClip,
  trimClipEnd,
  trimClipStart,
  type ClipEditResult,
} from './clip-edit';
import { clipResizeOps } from './gesture-clips';
import { beginGesture, moveGesture } from './gesture';
import { applyValid, gestureAsset, retimedAsset, TPF } from './gesture-fixtures';
import type { GestureClip } from './gesture-refs';

/** LS3 (f2-w2 draft, Q-LS3 a / Q-LS7 a): clip operations on clips with speed / loop. */

const clipsOf = (a: TimelineAsset, trackId = 'mv'): GestureClip[] =>
  (a.tracks.find((t) => t.id === trackId) as unknown as { clips: GestureClip[] }).clips;
const c1 = { trackId: 'mv', clipId: 'c1' };
const applied = (a: TimelineAsset, r: ClipEditResult): TimelineAsset => {
  if (!r.ok) throw new Error(JSON.stringify(r));
  return applyValid(a, r.ops);
};

describe('setClipSpeed (Q-LS7 a: the content stays, the length follows)', () => {
  it('speed 2 halves the length; keys keep their ticks; one apply', () => {
    const a = retimedAsset({});
    const r = setClipSpeed(a, TPF, c1, 2);
    const b = applied(a, r);
    const c = clipsOf(b)[0]!;
    expect(c.speed).toBe(2);
    expect(c.duration).toBe(4000);
    expect(c.start).toBe(4000);
    expect(c.curves![0]!.keys.map((k) => k.tick)).toEqual(
      clipsOf(a)[0]!.curves![0]!.keys.map((k) => k.tick),
    );
  });
  it('from speed 2 to 0.5 the content (duration·speed) is kept', () => {
    const a = retimedAsset({ speed: 2 }); // c1 duration 8000 at speed 2 = 16000 local ticks
    // end would be 4000 + 32000 = 36000: past c2 (20000) -> overlap
    const r = setClipSpeed(a, TPF, c1, 0.5);
    expect(r).toMatchObject({ ok: false, reason: 'overlap' });
    if (!r.ok) expect(r.message).toMatch(/speed/);
    const b = applied(a, setClipSpeed(a, TPF, c1, 1.6));
    expect(clipsOf(b)[0]!.duration).toBe(10000);
  });
  it('speed 1 removes the field; the same speed is no ops', () => {
    const a = retimedAsset({ speed: 2 });
    const b = applied(a, setClipSpeed(a, TPF, c1, 1));
    expect('speed' in clipsOf(b)[0]!).toBe(false);
    expect(clipsOf(b)[0]!.duration).toBe(16000); // 8000 at speed 2
    expect(setClipSpeed(a, TPF, c1, 2)).toMatchObject({ ok: true, ops: [] });
  });
  it('a loop keeps its cycle count', () => {
    const a = retimedAsset({ loop: { ticks: 2000 } }); // 4 cycles in 8000
    const b = applied(a, setClipSpeed(a, TPF, c1, 2));
    const c = clipsOf(b)[0]!;
    expect(c.duration).toBe(4000);
    expect(c.loop).toEqual({ ticks: 2000 });
  });
  it('refuses bad speeds, activation clips and too short results', () => {
    const a = retimedAsset({});
    for (const s of [0, 0.009, 100.5, 1.0005, Number.NaN])
      expect(setClipSpeed(a, TPF, c1, s)).toMatchObject({ ok: false, reason: 'bad-speed' });
    expect(setClipSpeed(a, TPF, { trackId: 'act', clipId: 'a1' }, 2)).toMatchObject({
      ok: false,
      reason: 'not-curve-clip',
    });
    // 8000 / 100 = 80 ticks < 1 frame (400)
    expect(setClipSpeed(a, TPF, c1, 100)).toMatchObject({ ok: false, reason: 'too-short' });
  });
  it('rounds the new length to a whole tick', () => {
    const a = retimedAsset({});
    const b = applied(a, setClipSpeed(a, TPF, c1, 3));
    expect(clipsOf(b)[0]!.duration).toBe(2667);
  });
});

describe('setClipLoop', () => {
  it('sets and clears the loop; the clip length stays', () => {
    const a = retimedAsset({});
    const b = applied(a, setClipLoop(a, TPF, c1, 2000));
    expect(clipsOf(b)[0]).toMatchObject({ loop: { ticks: 2000 }, duration: 8000 });
    const c = applied(b, setClipLoop(b, TPF, c1, null));
    expect('loop' in clipsOf(c)[0]!).toBe(false);
    expect(setClipLoop(a, TPF, c1, null)).toMatchObject({ ok: true, ops: [] });
  });
  it('without ticks: the last key tick (Q-LS5 a), at least one frame', () => {
    const a = retimedAsset({});
    expect(loopDefaultTicks(clipsOf(a)[0]!, TPF)).toBe(8000);
    const b = applied(a, setClipLoop(a, TPF, c1));
    expect(clipsOf(b)[0]!.loop).toEqual({ ticks: 8000 });
    expect(loopDefaultTicks(clipsOf(a)[1]!, TPF)).toBe(TPF); // one key at 0
  });
  it('refuses bad lengths and activation clips', () => {
    const a = retimedAsset({});
    for (const t of [0, -5, 1.5])
      expect(setClipLoop(a, TPF, c1, t)).toMatchObject({ ok: false, reason: 'bad-loop' });
    expect(setClipLoop(a, TPF, { trackId: 'act', clipId: 'a1' }, 400)).toMatchObject({
      ok: false,
      reason: 'not-curve-clip',
    });
  });
});

describe('start edits of a retimed clip are refused (Q-LS3 a)', () => {
  for (const [name, fields] of [
    ['speed', { speed: 2 }],
    ['loop', { loop: { ticks: 2000 } }],
  ] as const) {
    it(`${name}: split and start trim refused with a message that says what to do`, () => {
      const a = retimedAsset(fields);
      const s = splitClip(a, TPF, c1, 6000);
      expect(s).toMatchObject({ ok: false, reason: 'retimed' });
      if (!s.ok) expect(s.message).toMatch(/speed 1.*loop|loop.*speed 1/);
      const t = trimClipStart(a, TPF, c1, 4400);
      expect(t).toMatchObject({ ok: false, reason: 'retimed' });
      if (!t.ok) expect(t.message).toMatch(/start/);
      expect(trimClipStart(a, TPF, c1, 4000)).toMatchObject({ ok: true, ops: [] });
      // the start-edge drag does not move
      expect(clipResizeOps(a, TPF, c1, 'start', 800)).toMatchObject({ ops: [], blocked: true });
    });
  }
  it('LSR: dragging the start edge shows the same refusal as the trim', () => {
    const a = retimedAsset({ speed: 2 });
    const t = trimClipStart(a, TPF, c1, 4400);
    const g = beginGesture(a, { kind: 'clip-resize', clip: c1, side: 'start' }, 4000, [])!;
    const step = moveGesture(g, 4800)!;
    expect(step.invalid).toBe(true);
    expect(step.message).toBeTruthy();
    if (!t.ok) expect(step.message).toBe(t.message);
    // a plain clip's blocked drag has no message
    const p = beginGesture(
      gestureAsset(),
      { kind: 'clip-resize', clip: c1, side: 'start' },
      4000,
      [],
    )!;
    expect(moveGesture(p, -90000)!.message).toBeUndefined();
  });
  it('a plain clip still splits and trims', () => {
    const a = gestureAsset();
    expect(trimClipStart(a, TPF, c1, 4400).ok).toBe(true);
  });
});

describe('end trim / duplicate / copy / paste keep speed and loop', () => {
  const fields = { speed: 1.5, loop: { ticks: 2000 } };
  it('end trim and the end drag change the length only', () => {
    const a = retimedAsset(fields);
    const b = applied(a, trimClipEnd(a, TPF, c1, 16000));
    expect(clipsOf(b)[0]).toMatchObject({ ...fields, duration: 12000 });
    const d = clipResizeOps(a, TPF, c1, 'end', 800)!;
    expect(clipsOf(applyValid(a, d.ops))[0]).toMatchObject({ ...fields, duration: 8800 });
  });
  it('duplicate and paste copy the fields', () => {
    const a = retimedAsset(fields);
    const d = applied(a, duplicateClip(a, c1));
    expect(clipsOf(d).find((c) => c.start === 12000)).toMatchObject(fields);
    const cp = copyClip(a, c1);
    if (!cp.ok) throw new Error('copy');
    expect(cp.clipboard.clip).toMatchObject(fields);
    const p = pasteClip(a, 'mv', cp.clipboard, 40000);
    const b = applied(a, p);
    expect(clipsOf(b).find((c) => c.start === 40000)).toMatchObject(fields);
  });
});

describe('addClipInGap samples retimed neighbours at u (LS1 helpers)', () => {
  it('after a looped clip with post hold: the value at the clip end (u through localTickAt)', () => {
    // c1 keys (t:0): 0@0, 1@400, 2@800, 3@8000; loop 800 at speed 1: 8000 = 10 cycles exactly -> u = L = 800 -> 2
    const a = retimedAsset({ loop: { ticks: 800 } });
    clipsOf(a)[0]!.postExtrapolation = 'hold';
    const r = addClipInGap(a, TPF, 'mv', 14000);
    const b = applied(a, r);
    const made = clipsOf(b).find((c) => c.start === 12000)!;
    expect(made.curves![0]!.keys[0]!.value).toBe(2);
  });
  it('nothing shown: the previous clip end with speed reads u = duration·speed', () => {
    // speed 0.5: r = 8000 -> u = 4000 on 2@800 .. 3@8000 (cubic auto): not 3
    const a = retimedAsset({ speed: 0.5 });
    clipsOf(a)[1]!.preExtrapolation = 'none';
    const r = addClipInGap(a, TPF, 'mv', 14000);
    const made = clipsOf(applied(a, r)).find((c) => c.start === 12000)!;
    const v = made.curves![0]!.keys[0]!.value as number;
    expect(v).toBeGreaterThan(2);
    expect(v).toBeLessThan(3);
  });
});
