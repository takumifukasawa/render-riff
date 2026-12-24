import { describe, expect, it } from 'vitest';
import {
  applyControlSlots,
  createControlBindings,
  createParamRegistry,
  createParamSet,
  defineParams,
  getParam,
  heldParam,
  registerParamSet,
  resolveParam,
  setParamAny,
  setParamNormalized,
  type ParamSet,
} from '@render-riff/params';
import { createTimelineStack, type ComponentItem, type Scene } from '@render-riff/scene';
import { testEntity } from '@render-riff/scene/src/test-builders';
import type { ParamClip, TimelineAsset } from '@render-riff/timeline';
import {
  createTimelineCore,
  evaluateTimelineCore,
  mainTimelineDirector,
  restartTimelineCore,
  seekTimelineCore,
  setTimelineCorePlaying,
  setTimelineCorePreview,
  setTimelineCoreTransport,
  setTimelineSnapshot,
  type TimelineCore,
  type TimelineDirectorRun,
} from './timeline-core';
import {
  createTimelineParamPort,
  timelineHeldParams,
  timelineParamBase,
  timelineParamBases,
  type TimelineParamPort,
} from './timeline-params';

const schema = defineParams('fx', [
  { id: 'gain', label: 'gain', type: 'float', default: 1, min: -100, max: 100, midi: true },
  { id: 'mode', label: 'mode', type: 'enum', default: 'a', options: ['a', 'b'] },
  { id: 'tint', label: 'tint', type: 'vec3', default: [1, 2, 3] },
]);

/** A clip over [start, start + 1000) ticks: gain `from` -> `to` (linear). */
function gainClip(
  id: string,
  start: number,
  from: number,
  to: number,
  extra: Partial<ParamClip> = {},
): ParamClip {
  return {
    id,
    start,
    duration: 1000,
    curves: [
      {
        keys: [
          { tick: 0, value: from, interpolation: 'linear' },
          { tick: 1000, value: to, interpolation: 'linear' },
        ],
      },
    ],
    ...extra,
  };
}

/** 3 s timeline at 1000 ticks/s, 10 frames/s with param tracks. */
function asset(tracks: TimelineAsset['tracks']): TimelineAsset {
  return {
    format: 'render-riff.timeline',
    version: 1,
    tickResolution: 1000,
    displayRate: { num: 10, den: 1 },
    evaluation: 'subFrame',
    duration: 3000,
    tracks,
  } as TimelineAsset;
}

const NONE = { preExtrapolation: 'none', postExtrapolation: 'none' } as const;
/** gain 10 -> 20 over [1000, 2000), nothing outside. */
const gainTrack = (clip: Partial<ParamClip> = {}): TimelineAsset['tracks'][number] => ({
  id: 'g',
  kind: 'param',
  param: 'fx.gain',
  clips: [gainClip('c', 1000, 10, 20, { ...NONE, ...clip })],
});

const director = (id: string, timeline = 'intro'): ComponentItem => ({
  id,
  type: 'timelineDirector',
  data: { timeline, playOnAwake: true, wrap: 'hold' },
});

const sceneOf = (...directors: ComponentItem[]): Scene =>
  ({
    version: 8,
    entities: [testEntity({ id: 'dir', name: 'Director', components: directors })],
  }) as Scene;

type Rig = {
  core: TimelineCore;
  port: TimelineParamPort;
  set: ParamSet;
  warnings: string[];
  userParams: Set<string>;
  /** One frame of `dt` seconds. */
  step: (dt?: number, scene?: Scene) => void;
  gain: () => number;
};

function rig(timelines: Record<string, TimelineAsset>, scene = sceneOf(director('d'))): Rig {
  const set = createParamSet(schema);
  const registry = createParamRegistry();
  registerParamSet(registry, set);
  const port = createTimelineParamPort((id) => resolveParam(registry, id));
  const warnings: string[] = [];
  const core = createTimelineCore(createTimelineStack(), (m) => warnings.push(m), port);
  setTimelineSnapshot(core, {
    seq: 1,
    timelines: Object.entries(timelines).map(([name, timeline]) => ({
      name,
      status: 'ok' as const,
      timeline,
    })),
  });
  let seq = 0;
  return {
    core,
    port,
    set,
    warnings,
    userParams: new Set(),
    step: (dt = 0, s = scene) => void evaluateTimelineCore(core, s, dt, ++seq),
    gain: () => getParam(set, 'gain') as number,
  };
}

/** Play, then seek the main director to `tick` and evaluate that frame. */
function playAt(r: Rig, tick: number): void {
  setTimelineCorePlaying(r.core, true);
  r.step();
  seekTimelineCore(r.core, mainTimelineDirector(r.core), tick);
  r.step();
}

describe('timeline param write port (TL18, A2-1)', () => {
  it('takes the current value as base inside a clip and writes every frame there', () => {
    const r = rig({ intro: asset([gainTrack()]) });
    setParamAny(r.set, 'gain', 3);
    playAt(r, 1500);
    expect(r.gain()).toBe(15);
    expect(heldParam(r.set, 'gain')!.base).toBe(3);
    r.step(0.1);
    expect(r.gain()).toBe(16);
  });

  it('M3c: names the params it holds, only while a clip holds them', () => {
    const r = rig({ intro: asset([gainTrack()]) });
    expect(timelineHeldParams(r.port)).toEqual([]);
    playAt(r, 1500);
    expect(timelineHeldParams(r.port)).toEqual(['fx.gain']);
    setTimelineCorePlaying(r.core, false);
    r.step();
    expect(timelineHeldParams(r.port)).toEqual([]);
  });

  it('FU3: two ids of one param are one entry: one hold, saved under the canonical id', () => {
    const old = { ...gainTrack(), id: 'old', param: 'old.gain' } as TimelineAsset['tracks'][number];
    const r = rig({ intro: asset([old]), both: asset([gainTrack()]) });
    r.port.canonical = (id) => (id === 'old.gain' ? 'fx.gain' : id);
    setParamAny(r.set, 'gain', 3);
    playAt(r, 1500);
    expect(r.gain()).toBe(15);
    const bases: Record<string, unknown> = {};
    timelineParamBases(r.port, bases);
    expect(bases).toEqual({ 'fx.gain': 3 });
    expect(r.port.list.map((e) => e.id)).toEqual(['fx.gain']);
  });

  it('FU3: a new key (the lanes changed) resolves again: the old set is let go, the new one held', () => {
    const r = rig({ intro: asset([gainTrack()]) });
    let key = {};
    r.port.resolveKey = () => key;
    playAt(r, 1500);
    const next = createParamSet(schema);
    r.port.resolve = (id) => (id === 'fx.gain' ? { set: next, param: 'gain' } : null);
    r.step();
    expect(getParam(next, 'gain')).toBe(1); // cached until the key changes
    key = {};
    r.step();
    expect(r.gain()).toBe(1);
    expect(getParam(next, 'gain')).toBe(15);
    // the same set, another param of it is a move too
    r.port.resolve = () => null;
    key = {};
    r.step();
    expect(getParam(next, 'gain')).toBe(1);
  });

  it('a live write while held updates the base (shown value unchanged); MIDI counts apart', () => {
    const r = rig({ intro: asset([gainTrack()]) });
    playAt(r, 1500);
    setParamAny(r.set, 'gain', 7); // palette / param.set / Game view mouse
    expect(r.gain()).toBe(15);
    expect(timelineParamBase(r.port, 'fx.gain')).toBe(7);
    const registry = createParamRegistry();
    registerParamSet(registry, r.set);
    const midi = createControlBindings(registry, ['fx.gain'], [0]);
    applyControlSlots(midi, [0.75]); // -100..100 -> 50
    expect(r.gain()).toBe(15);
    const h = heldParam(r.set, 'gain')!;
    expect(h.base).toBe(50);
    expect(h.midiWrites).toBe(1);
    expect(h.liveWrites).toBe(2);
    // outside the clip the last live value shows
    seekTimelineCore(r.core, mainTimelineDirector(r.core), 2500);
    r.step();
    expect(r.gain()).toBe(50);
  });

  it('outside clips (none), the param returns to base; seeking before a clip shows base', () => {
    const r = rig({ intro: asset([gainTrack()]) });
    setParamAny(r.set, 'gain', 4);
    playAt(r, 500);
    expect(r.gain()).toBe(4);
    expect(heldParam(r.set, 'gain')).toBeUndefined();
    seekTimelineCore(r.core, mainTimelineDirector(r.core), 1000);
    r.step();
    expect(r.gain()).toBe(10);
    seekTimelineCore(r.core, mainTimelineDirector(r.core), 2500);
    r.step();
    expect(r.gain()).toBe(4);
    seekTimelineCore(r.core, mainTimelineDirector(r.core), 1500);
    r.step();
    seekTimelineCore(r.core, mainTimelineDirector(r.core), 0);
    r.step();
    expect(r.gain()).toBe(4);
  });

  it('clips without extrapolation fields default to none: a seek before the first clip shows base (TL22)', () => {
    const track: TimelineAsset['tracks'][number] = {
      id: 'g',
      kind: 'param',
      param: 'fx.gain',
      clips: [gainClip('c', 1000, 10, 20)],
    };
    const r = rig({ intro: asset([track]) });
    setParamAny(r.set, 'gain', 2);
    playAt(r, 1500);
    expect(r.gain()).toBe(15);
    seekTimelineCore(r.core, mainTimelineDirector(r.core), 0);
    r.step();
    expect(r.gain()).toBe(2);
    seekTimelineCore(r.core, mainTimelineDirector(r.core), 2500);
    r.step();
    expect(r.gain()).toBe(2);
  });

  it('extrapolation hold keeps the clip value outside the clip (0028 §3)', () => {
    const r = rig({
      intro: asset([gainTrack({ preExtrapolation: 'hold', postExtrapolation: 'hold' })]),
    });
    setParamAny(r.set, 'gain', 4);
    playAt(r, 500);
    expect(r.gain()).toBe(10);
    seekTimelineCore(r.core, mainTimelineDirector(r.core), 2500);
    r.step();
    expect(r.gain()).toBe(20);
  });

  it('Stop and Preview off return the param to base', () => {
    const r = rig({ intro: asset([gainTrack()]) });
    setParamAny(r.set, 'gain', 2);
    playAt(r, 1500);
    expect(r.gain()).toBe(15);
    setTimelineCorePlaying(r.core, false);
    expect(r.gain()).toBe(2);
    expect(heldParam(r.set, 'gain')).toBeUndefined();
    // Edit Preview at the Edit playhead, then off
    seekTimelineCore(r.core, mainTimelineDirector(r.core), 1200);
    setTimelineCorePreview(r.core, true);
    r.step();
    expect(r.gain()).toBe(12);
    setTimelineCorePreview(r.core, false);
    expect(r.gain()).toBe(2);
  });

  it('Restart keeps the hold; the param follows the clock back to 0 (outside: base)', () => {
    const r = rig({ intro: asset([gainTrack()]) });
    setParamAny(r.set, 'gain', 2);
    playAt(r, 1500);
    restartTimelineCore(r.core);
    r.step();
    expect(r.gain()).toBe(2);
  });

  it('the director stopping (wrap stop), disabled or removed returns the param to base', () => {
    const a = asset([gainTrack({ postExtrapolation: 'hold' })]);
    const stopAsset = { ...a, duration: 1500 } as TimelineAsset;
    const r = rig({ intro: a, short: stopAsset });
    setParamAny(r.set, 'gain', 3);
    playAt(r, 1500);
    expect(r.gain()).toBe(15);
    const disabled = sceneOf({ ...director('d'), data: { ...director('d').data, enabled: false } });
    r.step(0, disabled);
    expect(r.gain()).toBe(3);
    r.step(0, sceneOf()); // removed
    expect(r.gain()).toBe(3);

    const stopping = sceneOf({
      id: 'd2',
      type: 'timelineDirector',
      data: { timeline: 'short', playOnAwake: true, wrap: 'stop' },
    });
    setTimelineCorePlaying(r.core, false);
    setTimelineCorePlaying(r.core, true);
    r.step(0, stopping);
    seekTimelineCore(r.core, mainTimelineDirector(r.core), 1400);
    r.step(0, stopping);
    expect(r.gain()).toBe(14);
    r.step(0.2, stopping); // past the end: wrap stop clears the layer
    expect(r.gain()).toBe(3);
  });

  it('clip ease in / out blends from base by the weight (A2-5)', () => {
    const r = rig({
      intro: asset([
        {
          id: 'g',
          kind: 'param',
          param: 'fx.gain',
          clips: [
            {
              id: 'c',
              start: 1000,
              duration: 1000,
              ...NONE,
              easeIn: { ticks: 200 },
              easeOut: { ticks: 400 },
              curves: [{ keys: [{ tick: 0, value: 10, interpolation: 'constant' }] }],
            },
          ],
        },
      ]),
    });
    setParamAny(r.set, 'gain', 2);
    playAt(r, 1100); // wIn = 0.5
    expect(r.gain()).toBe(6);
    seekTimelineCore(r.core, mainTimelineDirector(r.core), 1500); // w = 1
    r.step();
    expect(r.gain()).toBe(10);
    seekTimelineCore(r.core, mainTimelineDirector(r.core), 1900); // wOut = 0.25
    r.step();
    expect(r.gain()).toBe(4);
  });

  it('a non-number param switches to the clip value while w > 0', () => {
    const r = rig({
      intro: asset([
        {
          id: 'm',
          kind: 'param',
          param: 'fx.mode',
          clips: [
            {
              id: 'c',
              start: 1000,
              duration: 1000,
              ...NONE,
              easeIn: { ticks: 200 },
              curves: [{ keys: [{ tick: 0, value: 'b', interpolation: 'constant' }] }],
            },
          ],
        },
      ]),
    });
    playAt(r, 1000); // w = 0: base
    expect(getParam(r.set, 'mode')).toBe('a');
    seekTimelineCore(r.core, mainTimelineDirector(r.core), 1010);
    r.step();
    expect(getParam(r.set, 'mode')).toBe('b');
    seekTimelineCore(r.core, mainTimelineDirector(r.core), 2500);
    r.step();
    expect(getParam(r.set, 'mode')).toBe('a');
  });

  it('a vector param: the channels a track writes blend, the others keep the base', () => {
    const r = rig({
      intro: asset([
        {
          id: 't',
          kind: 'param',
          param: 'fx.tint',
          clips: [
            {
              id: 'c',
              start: 1000,
              duration: 1000,
              ...NONE,
              curves: [{ channel: 1, keys: [{ tick: 0, value: 9, interpolation: 'constant' }] }],
            },
          ],
        },
      ]),
    });
    playAt(r, 1500);
    expect(getParam(r.set, 'tint')).toEqual([1, 9, 3]);
    seekTimelineCore(r.core, mainTimelineDirector(r.core), 2500);
    r.step();
    expect(getParam(r.set, 'tint')).toEqual([1, 2, 3]);
  });

  it('with several directors the later one in scene order wins a param both write (warned)', () => {
    const a = asset([gainTrack()]);
    const b = asset([
      { id: 'g2', kind: 'param', param: 'fx.gain', clips: [gainClip('c', 1000, 100, 100, NONE)] },
    ]);
    const r = rig({ a, b }, sceneOf(director('d1', 'a'), director('d2', 'b')));
    setParamAny(r.set, 'gain', 1);
    setTimelineCorePlaying(r.core, true);
    r.step();
    for (const d of r.core.directors) seekTimelineCore(r.core, d, 1500);
    r.step();
    expect(r.gain()).toBe(100);
    expect(heldParam(r.set, 'gain')!.base).toBe(1);
    expect(r.warnings.some((w) => /param fx\.gain is driven by more than one/.test(w))).toBe(true);
    // the later director outside its clip: the earlier one shows
    seekTimelineCore(r.core, r.core.directors[1]!, 2500);
    r.step();
    expect(r.gain()).toBe(15);
  });

  it('never touches userParams; session / last-good see the base', () => {
    const r = rig({ intro: asset([gainTrack()]) });
    setParamAny(r.set, 'gain', 5);
    playAt(r, 1500);
    expect(r.userParams.size).toBe(0);
    const state: Record<string, unknown> = { 'fx.gain': r.gain() };
    timelineParamBases(r.port, state);
    expect(state['fx.gain']).toBe(5);
  });

  it('an unknown param warns once and writes nothing', () => {
    const r = rig({
      intro: asset([
        { id: 'x', kind: 'param', param: 'lighting.sun', clips: [gainClip('c', 0, 1, 2)] },
      ]),
    });
    playAt(r, 500);
    r.step(0.1);
    expect(r.warnings.filter((w) => w.includes('param lighting.sun is not known')).length).toBe(1);
  });

  it('a set that goes away (the stage-3 view closed) re-resolves; the new set is held afresh', () => {
    const r = rig({ intro: asset([gainTrack()]) });
    const other = createParamSet(schema);
    let current: ParamSet = r.set;
    r.port.resolve = (id) => (id === 'fx.gain' ? { set: current, param: 'gain' } : null);
    r.port.resolveKey = () => current;
    playAt(r, 1500);
    expect(r.gain()).toBe(15);
    current = other;
    r.step(0.1);
    expect(r.gain()).toBe(1); // released on the old set
    expect(getParam(other, 'gain')).toBe(16);
  });

  it('a steady frame allocates no new hold or entry', () => {
    const r = rig({ intro: asset([gainTrack()]) });
    playAt(r, 1500);
    const h = heldParam(r.set, 'gain');
    const n = r.port.list.length;
    for (let i = 0; i < 5; i++) r.step(0.01);
    expect(heldParam(r.set, 'gain')).toBe(h);
    expect(r.port.list.length).toBe(n);
  });
});

describe('param track liveOverride (TL19, A2-2)', () => {
  const overrideTrack = (
    liveOverride: boolean,
    clip: Partial<ParamClip> = { preExtrapolation: 'hold', postExtrapolation: 'hold' },
  ): TimelineAsset['tracks'][number] => ({
    id: 'g',
    kind: 'param',
    param: 'fx.gain',
    liveOverride,
    clips: [gainClip('c', 1000, 10, 20, clip)],
  });
  const midiMove = (r: Rig, v: number): void => {
    const registry = createParamRegistry();
    registerParamSet(registry, r.set);
    applyControlSlots(createControlBindings(registry, ['fx.gain'], [0]), [v]);
  };

  it('off: a MIDI move only updates base; the timeline keeps winning', () => {
    const r = rig({ intro: asset([overrideTrack(false)]) });
    playAt(r, 1500);
    midiMove(r, 0.75);
    r.step(0.1);
    expect(r.gain()).toBe(16);
    expect(heldParam(r.set, 'gain')!.base).toBe(50);
  });

  it('on: a MIDI move pauses the track: it stops writing, the base shows and follows MIDI', () => {
    const r = rig({ intro: asset([overrideTrack(true)]) });
    playAt(r, 1500);
    midiMove(r, 0.75);
    r.step(0.1);
    expect(r.gain()).toBe(50); // base (the MIDI value), not the last timeline value
    expect(heldParam(r.set, 'gain')).toBeUndefined(); // the hold is released
    // a later MIDI move shows at once
    midiMove(r, 1);
    expect(r.gain()).toBe(100);
    r.step(0.1);
    expect(r.gain()).toBe(100);
    seekTimelineCore(r.core, r.core.directors[0]!, 1000); // a seek ends the pause
    r.step();
    expect(r.gain()).toBe(10);
  });

  it('after the pause ends the track takes the param again with the then-current value as base', () => {
    const r = rig({ intro: asset([overrideTrack(true)]) });
    playAt(r, 1500);
    midiMove(r, 0.75);
    r.step(0.1);
    midiMove(r, 1);
    seekTimelineCore(r.core, r.core.directors[0]!, 1500);
    r.step();
    expect(heldParam(r.set, 'gain')!.base).toBe(100);
    expect(r.gain()).toBe(15);
    setTimelineCorePlaying(r.core, false);
    expect(r.gain()).toBe(100);
  });

  it('Restart ends the pause', () => {
    const r = rig({ intro: asset([overrideTrack(true)]) });
    playAt(r, 1500);
    midiMove(r, 0.75);
    r.step(0.1);
    restartTimelineCore(r.core);
    seekTimelineCore(r.core, r.core.directors[0]!, 1500);
    r.step();
    expect(r.gain()).toBe(15);
  });

  it('play at the end (starts over) ends the pause', () => {
    const r = rig({ intro: asset([overrideTrack(true)]) });
    const d = (): TimelineDirectorRun => mainTimelineDirector(r.core)!;
    playAt(r, 1500);
    midiMove(r, 0.75);
    r.step(0.1);
    expect(r.gain()).toBe(50);
    setTimelineCoreTransport(d(), false, r.port);
    d().clock!.ended = true;
    setTimelineCoreTransport(d(), true, r.port);
    r.step(); // the start-over frame (tick 0)
    for (let i = 0; i < 5; i++) r.step(0.1); // tick 500
    expect(r.gain()).toBe(10); // not paused (a pause would show base 50): pre-hold of the clip
    for (let i = 0; i < 10; i++) r.step(0.1); // tick 1500
    expect(r.gain()).toBeCloseTo(15, 5);
  });

  it('Preview off ends the pause', () => {
    const r = rig({ intro: asset([overrideTrack(true)]) });
    setTimelineCorePreview(r.core, true);
    r.step();
    seekTimelineCore(r.core, mainTimelineDirector(r.core), 1500);
    r.step();
    midiMove(r, 0.75);
    r.step(0.1);
    expect(r.gain()).toBe(50);
    setTimelineCorePreview(r.core, false);
    setTimelineCorePreview(r.core, true);
    r.step();
    seekTimelineCore(r.core, mainTimelineDirector(r.core), 1500);
    r.step();
    expect(r.gain()).toBe(15);
  });

  it('stays paused across leaving and re-entering a clip, until a seek', () => {
    const r = rig({ intro: asset([overrideTrack(true, NONE)]) });
    playAt(r, 1500);
    midiMove(r, 0.75);
    r.step(0.1);
    for (let i = 0; i < 6; i++) r.step(0.1); // tick 2200: past the clip (none): base
    expect(r.gain()).toBe(50);
    const d = r.core.directors[0]!;
    d.clock!.tick = 1200; // loop-like re-entry without a seek
    r.step();
    expect(r.gain()).toBe(50); // still paused
    seekTimelineCore(r.core, d, 1200);
    r.step();
    expect(r.gain()).toBe(12);
  });

  it('Stop ends the pause', () => {
    const r = rig({ intro: asset([overrideTrack(true)]) });
    playAt(r, 1500);
    midiMove(r, 0.75);
    r.step(0.1);
    setTimelineCorePlaying(r.core, false);
    expect(r.gain()).toBe(50);
    playAt(r, 1500);
    expect(r.gain()).toBe(15);
  });

  it('a renamed timeline (its clock restarts at 0) ends the pause (RA1)', () => {
    const t = asset([overrideTrack(true)]);
    const r = rig({ intro: t, outro: t });
    playAt(r, 1500);
    midiMove(r, 0.75);
    r.step(0.1);
    expect(r.gain()).toBe(50);
    const renamed = sceneOf(director('d', 'outro'));
    r.step(0, renamed); // the new clock at 0
    r.step(0.1, renamed);
    expect(r.gain()).toBe(10); // the clip's pre-hold, not base 50
  });

  it('a director removed and added again (a fresh clock) ends the pause (RA1)', () => {
    const r = rig({ intro: asset([overrideTrack(true)]) });
    playAt(r, 1500);
    midiMove(r, 0.75);
    r.step(0.1);
    expect(r.gain()).toBe(50);
    r.step(0.1, sceneOf()); // removed: base
    const back = sceneOf(director('d'));
    r.step(0, back);
    r.step(0.1, back);
    expect(r.gain()).toBe(10);
  });

  it('an iPhone remote write pauses like MIDI (F5 A3); off: it only updates base', () => {
    const on = rig({ intro: asset([overrideTrack(true)]) });
    playAt(on, 1500);
    setParamNormalized(on.set, 'gain', 0.75, 'remote');
    on.step(0.1);
    expect(on.gain()).toBe(50);
    expect(heldParam(on.set, 'gain')).toBeUndefined();
    const off = rig({ intro: asset([overrideTrack(false)]) });
    playAt(off, 1500);
    setParamNormalized(off.set, 'gain', 0.75, 'remote');
    off.step(0.1);
    expect(off.gain()).toBe(16);
    expect(heldParam(off.set, 'gain')!.base).toBe(50);
  });

  it('non-MIDI live writes never pause', () => {
    const r = rig({ intro: asset([overrideTrack(true)]) });
    playAt(r, 1500);
    setParamAny(r.set, 'gain', 7);
    r.step(0.1);
    expect(r.gain()).toBe(16);
  });

  it('only the overridden track pauses; MIDI before the track takes the param does not', () => {
    const r = rig({ intro: asset([overrideTrack(true)]) });
    midiMove(r, 0.75); // not held yet: plain write
    playAt(r, 1500);
    expect(r.gain()).toBe(15);
    expect(heldParam(r.set, 'gain')!.base).toBe(50);
  });
});
