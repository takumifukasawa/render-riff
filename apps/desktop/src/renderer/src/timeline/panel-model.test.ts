import { describe, expect, it } from 'vitest';
import { ent, sampleAsset, sceneOf } from './view-model-fixtures';
import {
  mainDirector,
  maxScrollTop,
  panelTimeline,
  secondsTip,
  visibleRowWindow,
  wheelAction,
} from './panel-model';
import type { TimelineSnapshot } from '../../../shared/timeline-files';

const withDirector = (name: string, enabled = true) => {
  const e = ent('d1', 'Dir');
  (e.components as unknown[]).push({
    id: 'tc',
    type: 'timelineDirector',
    data: { timeline: name, ...(enabled ? {} : { enabled: false }) },
  });
  return e;
};

describe('TB7a: mainDirector', () => {
  it('is the first enabled director in scene order', () => {
    const scene = sceneOf(ent('a', 'A'), withDirector('intro'), withDirector('outro'));
    expect(mainDirector(scene)).toMatchObject({ entity: 'd1', component: 'tc', timeline: 'intro' });
  });
  it('is null without a scene or a director', () => {
    expect(mainDirector(null)).toBeNull();
    expect(mainDirector(sceneOf(ent('a', 'A')))).toBeNull();
  });
});

describe('TB7a: panelTimeline', () => {
  const dir = { entity: 'd1', component: 'tc', timeline: 'intro', data: {} };
  const asset = sampleAsset();
  const snap = (timelines: TimelineSnapshot['timelines']): TimelineSnapshot => ({
    seq: 1,
    timelines,
  });
  it('shows an ok file', () => {
    const r = panelTimeline(dir, snap([{ name: 'intro', status: 'ok', timeline: asset }]));
    expect(r).toEqual({ kind: 'ok', name: 'intro', asset });
  });
  it('says why nothing is shown', () => {
    expect(panelTimeline(null, null).kind).toBe('empty');
    expect(panelTimeline({ ...dir, timeline: '' }, snap([]))).toMatchObject({ kind: 'empty' });
    expect(panelTimeline(dir, null)).toMatchObject({ message: 'Loading timelines' });
    expect(panelTimeline(dir, snap([]))).toMatchObject({
      message: 'No file timelines/intro.timeline.json',
    });
    expect(
      panelTimeline(
        dir,
        snap([{ name: 'intro', status: 'bad', problems: ['not json'], kept: true }]),
      ),
    ).toMatchObject({ message: 'intro: not json' });
  });
});

describe('TB7a: wheelAction', () => {
  const w = (o: Partial<Parameters<typeof wheelAction>[0]>) =>
    wheelAction({ deltaX: 0, deltaY: 0, ctrlKey: false, metaKey: false, shiftKey: false, ...o });
  it('Mod+wheel zooms (up = in), clamped per event', () => {
    const up = w({ ctrlKey: true, deltaY: -100 });
    const down = w({ metaKey: true, deltaY: 100 });
    expect(up.kind === 'zoom' && up.factor).toBeCloseTo(1.25);
    expect(down.kind === 'zoom' && down.factor).toBeCloseTo(0.8);
    const big = w({ ctrlKey: true, deltaY: -5000 });
    expect(big.kind === 'zoom' && big.factor).toBeCloseTo(1.25 ** 3);
  });
  it('Shift+wheel and a horizontal wheel scroll sideways; else vertical', () => {
    expect(w({ shiftKey: true, deltaY: 40 })).toEqual({ kind: 'scroll-x', dx: 40 });
    expect(w({ deltaX: 30, deltaY: 5 })).toEqual({ kind: 'scroll-x', dx: 30 });
    expect(w({ deltaY: 30 })).toEqual({ kind: 'scroll-y', dy: 30 });
  });
});

describe('TB7a: row window and texts', () => {
  it('windows the rows with overscan, clamped to the list', () => {
    expect(visibleRowWindow(0, 100, 20, 50, 2)).toEqual({ first: 0, last: 7 });
    expect(visibleRowWindow(500, 100, 20, 50, 2)).toEqual({ first: 23, last: 32 });
    expect(visibleRowWindow(5000, 100, 20, 50, 2)).toEqual({ first: 50, last: 50 });
  });
  it('max scroll', () => {
    expect(maxScrollTop(10, 20, 150)).toBe(50);
    expect(maxScrollTop(2, 20, 150)).toBe(0);
  });
  it('seconds tooltip', () => {
    expect(secondsTip(24000, 24000, 400)).toBe('1.000 s (frame 60)');
  });
});
