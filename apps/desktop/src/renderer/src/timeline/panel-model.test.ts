import { describe, expect, it } from 'vitest';
import { ent, sampleAsset, sceneOf } from './view-model-fixtures';
import {
  choiceOfValue,
  entityDirector,
  followSelection,
  panelFileTimeline,
  resolvePanelChoice,
  scrubFrame,
  sourceValue,
  timelineOptions,
  unassignedFiles,
  mainDirector,
  maxScrollTop,
  panelTimeline,
  frameLabel,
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
    // RB2 (L8): before the scene loads the panel says so, not "no director"
    expect(panelTimeline(null, null, false)).toEqual({
      kind: 'empty',
      message: 'Loading the scene',
    });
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
    expect(secondsTip(24000, 24000, 400, { bpm: 120 })).toBe('1.000 s (frame 60) · 1.3');
    expect(secondsTip(3000, 24000, 400, { bpm: 120 })).toBe('0.125 s (frame 7.5) · 1.1');
  });
});

describe('TB7c: which timeline the panel shows', () => {
  const dir = (id: string, name: string, timeline: string, enabled = true) => {
    const e = ent(id, name);
    (e.components as unknown[]).push({
      id: `c-${id}`,
      type: 'timelineDirector',
      data: { timeline, ...(enabled ? {} : { enabled: false }) },
    });
    return e;
  };
  const scene = sceneOf(ent('a', 'A'), dir('d1', 'Intro', 'intro'), dir('d2', 'Outro', 'outro'));

  it('nothing picked: the main director', () => {
    const s = resolvePanelChoice(scene, null);
    expect(s.director?.entity).toBe('d1');
    expect(s.file).toBe('intro');
  });

  it('follows the selected entity director; another selection keeps the last one', () => {
    let c = followSelection(scene, 'd2', null);
    expect(c).toEqual({ kind: 'director', entity: 'd2', component: 'c-d2' });
    c = followSelection(scene, 'a', c);
    expect(resolvePanelChoice(scene, c).file).toBe('outro');
    expect(followSelection(scene, null, c)).toBe(c);
  });

  it('a picked director that is gone falls back to the main one', () => {
    const c = { kind: 'director', entity: 'zz', component: 'c' } as const;
    expect(resolvePanelChoice(scene, c).director?.entity).toBe('d1');
  });

  it('an unassigned file has no director until one uses it', () => {
    const c = { kind: 'file', name: 'loose' } as const;
    expect(resolvePanelChoice(scene, c)).toEqual({ director: null, file: 'loose' });
    const s2 = sceneOf(dir('d3', 'Later', 'loose'));
    expect(resolvePanelChoice(s2, c).director?.entity).toBe('d3');
  });

  it('the Select lists directors then the files no director uses; values round-trip', () => {
    const opts = timelineOptions(scene, ['outro', 'loose', 'intro', 'b']);
    expect(opts.map((o) => o.label)).toEqual([
      'Intro · intro',
      'Outro · outro',
      'b (no director)',
      'loose (no director)',
    ]);
    for (const o of opts) {
      const s = resolvePanelChoice(scene, choiceOfValue(o.value));
      expect(sourceValue(s)).toBe(o.value);
    }
    expect(unassignedFiles(scene, ['intro'])).toEqual([]);
    expect(choiceOfValue('nope')).toBeNull();
  });

  it('entityDirector prefers an enabled director of the entity', () => {
    const e = dir('d4', 'Two', 'off', false);
    (e.components as unknown[]).push({
      id: 'c-on',
      type: 'timelineDirector',
      data: { timeline: 'on' },
    });
    expect(entityDirector(sceneOf(e), 'd4')?.timeline).toBe('on');
    expect(entityDirector(scene, 'a')).toBeNull();
  });

  it('panelFileTimeline says why an unassigned file cannot be shown', () => {
    expect(panelFileTimeline('x', null)).toEqual({ kind: 'empty', message: 'Loading timelines' });
    expect(panelFileTimeline('x', { seq: 1, timelines: [] }).kind).toBe('empty');
  });

  it('scrubFrame snaps to whole frames inside the timeline', () => {
    const v = { originTick: 0, pxPerTick: 0.01 }; // 100 ticks per px
    expect(scrubFrame(14, v, 400, 24000)).toEqual({ frame: 4, tick: 1600 }); // 1400 ticks = 3.5 f
    expect(scrubFrame(-50, v, 400, 24000).frame).toBe(0);
    expect(scrubFrame(10000, v, 400, 24000).frame).toBe(60);
  });
});

describe('frameLabel (off-frame positions show up to 2 decimals)', () => {
  it('whole frames stay whole, off-frame positions keep 2 decimals', () => {
    expect(frameLabel(60)).toBe('60');
    expect(frameLabel(60.001)).toBe('60');
    expect(frameLabel(7.5)).toBe('7.5');
    expect(frameLabel(7.3333)).toBe('7.33');
    expect(frameLabel(-0.25)).toBe('-0.25');
  });
});
