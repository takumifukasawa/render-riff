import { describe, expect, it } from 'vitest';
import type { TimelineAsset } from '@render-riff/timeline';
import { runCommandFromApi } from '../api/commands-api';
import { createCommandRegistry, registerCommands } from '../commands/registry';
import { timelineEditCommands } from './commands';
import type { ClipPanelContext, TimelinePanelHandle } from './commands-panel';
import { applyTimelineSnapshot, createTimelineDocs, timelineDoc, timelineDocFile } from './docs';
import { gestureAsset } from './gesture-fixtures';
import { undoTimelineDoc } from './docs';

/** EE3: the custom easing commands through commands.run. */

function withEasings(): TimelineAsset {
  const a = gestureAsset();
  a.easings = {
    soft: {
      keys: [
        { x: 0, y: 0, interpolation: 'cubic' },
        { x: 0.5, y: 0.2, interpolation: 'linear' },
        { x: 1, y: 1, interpolation: 'cubic' },
      ],
    },
    other: {
      keys: [
        { x: 0, y: 0, interpolation: 'linear' },
        { x: 1, y: 1, interpolation: 'linear' },
      ],
    },
  };
  // c1: easeIn and the first key point at soft
  const mv = a.tracks.find((t) => t.id === 'mv') as unknown as {
    clips: {
      id: string;
      easeIn?: { ticks: number; ease: string };
      curves: { keys: Record<string, unknown>[] }[];
    }[];
  };
  const c1 = mv.clips.find((c) => c.id === 'c1')!;
  c1.easeIn = { ticks: 800, ease: 'custom:soft' };
  c1.curves[0]!.keys[1] = { ...c1.curves[0]!.keys[1]!, interpolation: 'ease', ease: 'custom:soft' };
  return a;
}

function fixture(panel = true) {
  const docs = createTimelineDocs({
    save: () => new Promise(() => {}),
    log: () => {},
    setTimer: () => 0,
    clearTimer: () => {},
  });
  applyTimelineSnapshot(docs, {
    seq: 1,
    timelines: [{ name: 'main', status: 'ok', timeline: withEasings(), rev: 1 }],
  });
  const hints: string[] = [];
  const ctx: ClipPanelContext = {
    selectedClips: () => [],
    trackId: () => null,
    playhead: () => 0,
    editable: () => true,
    hint: (m) => hints.push(m),
    select: () => {},
  };
  const handle = panel
    ? ({
        timeline: () => 'main',
        addKey: () => 0,
        deleteSelection: () => 0,
        frameAll: () => 0,
        clips: ctx,
      } as TimelinePanelHandle)
    : null;
  const reg = createCommandRegistry();
  registerCommands(
    reg,
    timelineEditCommands({
      docs: () => docs,
      transport: () => ({}) as never,
      panel: () => handle,
      focused: () => true,
    }),
  );
  const run = async (id: string, args?: unknown) =>
    ((await runCommandFromApi(reg, { id, args })) as { result: Record<string, unknown> }).result;
  const asset = () => timelineDoc(docs, 'main')!;
  const undos = () => timelineDocFile(docs, 'main')!.history!.undo.length;
  const undo = () => undoTimelineDoc(docs, 'main');
  return { run, asset, undos, undo, hints };
}

const c1 = (a: TimelineAsset) =>
  (
    a.tracks.find((t) => t.id === 'mv') as unknown as {
      clips: {
        id: string;
        easeIn?: { ease?: string };
        curves: { keys: { ease?: string; interpolation: string }[] }[];
      }[];
    }
  ).clips.find((c) => c.id === 'c1')!;

describe('timeline.createEasing', () => {
  it('creates the default S under the next free name: one undo step, answer names file and easing', async () => {
    const f = fixture();
    const r = await f.run('timeline.createEasing');
    expect(r).toMatchObject({ ok: true, file: 'main', easing: 'ease', keys: 2 });
    expect(Object.keys(f.asset().easings!)).toEqual(['soft', 'other', 'ease']);
    expect(f.undos()).toBe(1);
    f.undo();
    expect(Object.keys(f.asset().easings!)).toEqual(['soft', 'other']);
  });
  it('easing name, keys and assign (a key ease, a clip ease out) in the same undo step', async () => {
    const f = fixture(false);
    const keys = [
      { x: 0, y: 0, interpolation: 'cubic' },
      { x: 1, y: 1, interpolation: 'cubic' },
    ];
    const r = await f.run('timeline.createEasing', {
      name: 'main',
      easing: 'snap',
      keys,
      assign: { track: 'mv', clip: 'c1', curve: 'transform.t:0', tick: 800 },
    });
    expect(r).toMatchObject({ ok: true, easing: 'snap', assigned: true });
    expect(c1(f.asset()).curves[0]!.keys[2]).toMatchObject({
      interpolation: 'ease',
      ease: 'custom:snap',
    });
    expect(f.undos()).toBe(1);
    f.undo();
    expect(f.asset().easings).not.toHaveProperty('snap');
    const r2 = await f.run('timeline.createEasing', {
      name: 'main',
      easing: 'snap',
      keys,
      assign: { track: 'mv', clip: 'c1', side: 'out' },
    });
    expect(r2).toMatchObject({ ok: true, easing: 'snap', assigned: true });
    expect(f.undos()).toBe(1);
    expect(
      (
        f.asset().tracks.find((t) => t.id === 'mv') as never as {
          clips: { id: string; easeOut?: { ease?: string } }[];
        }
      ).clips[0]!.easeOut?.ease,
    ).toBe('custom:snap');
  });
  it('refuses an existing, reserved or bad name and bad keys with the EE1 code', async () => {
    const f = fixture();
    expect(await f.run('timeline.createEasing', { easing: 'soft' })).toMatchObject({
      ok: false,
      reason: 'name-exists',
    });
    expect(await f.run('timeline.createEasing', { easing: 'bad name' })).toMatchObject({
      ok: false,
      reason: 'bad-name',
    });
    const r = await f.run('timeline.createEasing', {
      keys: [
        { x: 0.2, y: 0, interpolation: 'cubic' },
        { x: 1, y: 1, interpolation: 'cubic' },
      ],
    });
    expect(r).toMatchObject({ ok: false, reason: 'bad-keys' });
    expect(f.undos()).toBe(0);
    expect(f.hints.length).toBe(3);
  });
});

describe('timeline.renameEasing / deleteEasing', () => {
  it('rename rewrites the references in one undo step', async () => {
    const f = fixture();
    const r = await f.run('timeline.renameEasing', { from: 'soft', to: 'smooth' });
    expect(r).toMatchObject({
      ok: true,
      file: 'main',
      easing: 'smooth',
      from: 'soft',
      references: 2,
    });
    expect(c1(f.asset()).easeIn?.ease).toBe('custom:smooth');
    expect(f.undos()).toBe(1);
    f.undo();
    expect(c1(f.asset()).easeIn?.ease).toBe('custom:soft');
    expect(Object.keys(f.asset().easings!)).toContain('soft');
  });
  it('rename refuses a missing easing and an existing name', async () => {
    const f = fixture();
    expect(await f.run('timeline.renameEasing', { from: 'nope', to: 'x' })).toMatchObject({
      ok: false,
      reason: 'no-easing',
    });
    expect(await f.run('timeline.renameEasing', { from: 'soft', to: 'other' })).toMatchObject({
      ok: false,
      reason: 'name-exists',
    });
    expect(f.undos()).toBe(0);
  });
  it('delete replaces the references (default sineInOut, or replaceWith), one undo step', async () => {
    const f = fixture();
    const r = await f.run('timeline.deleteEasing', { easing: 'soft', replaceWith: 'custom:other' });
    expect(r).toMatchObject({
      ok: true,
      easing: 'soft',
      replacedWith: 'custom:other',
      references: 2,
    });
    expect(c1(f.asset()).easeIn?.ease).toBe('custom:other');
    expect(f.asset().easings).not.toHaveProperty('soft');
    expect(f.undos()).toBe(1);
    f.undo();
    expect(f.asset().easings).toHaveProperty('soft');
    expect(c1(f.asset()).easeIn?.ease).toBe('custom:soft');
    await f.run('timeline.deleteEasing', { easing: 'soft' });
    expect(c1(f.asset()).curves[0]!.keys[1]!.ease).toBe('sineInOut');
  });
  it('delete refuses a bad replacement and a missing easing', async () => {
    const f = fixture();
    expect(
      await f.run('timeline.deleteEasing', { easing: 'soft', replaceWith: 'custom:soft' }),
    ).toMatchObject({ ok: false, reason: 'bad-replacement' });
    expect(await f.run('timeline.deleteEasing', { easing: 'nope' })).toMatchObject({
      ok: false,
      reason: 'no-easing',
    });
    expect(f.undos()).toBe(0);
  });
});

describe('easing key commands', () => {
  it('addEasingKey / deleteEasingKey', async () => {
    const f = fixture();
    const r = await f.run('timeline.addEasingKey', { easing: 'other', x: 0.25 });
    expect(r).toMatchObject({ ok: true, file: 'main', easing: 'other', index: 1 });
    expect(f.asset().easings!['other']!.keys).toHaveLength(3);
    expect(f.undos()).toBe(1);
    f.undo();
    expect(f.asset().easings!['other']!.keys).toHaveLength(2);
    expect(await f.run('timeline.addEasingKey', { easing: 'other', x: 0.5, y: 0.9 })).toMatchObject(
      { ok: true },
    );
    expect(await f.run('timeline.addEasingKey', { easing: 'other', x: 0.5 })).toMatchObject({
      ok: false,
      reason: 'key-exists',
    });
    expect(await f.run('timeline.deleteEasingKey', { easing: 'other', index: 1 })).toMatchObject({
      ok: true,
    });
    expect(await f.run('timeline.deleteEasingKey', { easing: 'other', index: 0 })).toMatchObject({
      ok: false,
      reason: 'end-key',
    });
    expect(await f.run('timeline.deleteEasingKey', { easing: 'other', index: 7 })).toMatchObject({
      ok: false,
      reason: 'no-key',
    });
  });
  it('setEasingKey: x / y / interpolation / tangents chain into one undo step', async () => {
    const f = fixture();
    const r = await f.run('timeline.setEasingKey', {
      easing: 'soft',
      index: 1,
      x: 0.4,
      y: 1.2,
      interpolation: 'ease',
      ease: 'quadIn',
      inTangent: 1,
      outTangent: 3,
    });
    expect(r).toMatchObject({ ok: true, easing: 'soft', index: 1 });
    expect(f.asset().easings!['soft']!.keys[1]).toMatchObject({
      x: 0.4,
      y: 1.2,
      interpolation: 'ease',
      ease: 'quadIn',
      tangentMode: 'break',
      inTangent: 1,
      outTangent: 3,
    });
    expect(f.undos()).toBe(1);
    f.undo();
    expect(f.asset().easings!['soft']!.keys[1]).toMatchObject({ x: 0.5, y: 0.2 });
  });
  it('setEasingKey tangentMode flat and refusals', async () => {
    const f = fixture();
    expect(
      await f.run('timeline.setEasingKey', { easing: 'soft', index: 1, tangentMode: 'flat' }),
    ).toMatchObject({ ok: true });
    expect(f.asset().easings!['soft']!.keys[1]).toMatchObject({ tangentMode: 'user', tangent: 0 });
    const n = f.undos();
    expect(
      await f.run('timeline.setEasingKey', { easing: 'soft', index: 0, x: 0.3 }),
    ).toMatchObject({ ok: false, reason: 'end-key' });
    expect(
      await f.run('timeline.setEasingKey', {
        easing: 'soft',
        index: 1,
        interpolation: 'linear',
        ease: 'quadIn',
      }),
    ).toMatchObject({ ok: false, reason: 'bad-ease' });
    expect(
      await f.run('timeline.setEasingKey', {
        easing: 'soft',
        index: 1,
        tangent: 1,
        tangentMode: 'auto',
      }),
    ).toMatchObject({ ok: false, reason: 'bad-value' });
    expect(await f.run('timeline.setEasingKey', { easing: 'soft', index: 1 })).toMatchObject({
      ok: false,
      reason: 'bad-args',
    });
    expect(f.undos()).toBe(n);
  });
});

describe('timeline.assignEasing', () => {
  it('points a clip ease in / out at an easing; unknown easings are refused', async () => {
    const f = fixture();
    const r = await f.run('timeline.assignEasing', {
      ease: 'custom:other',
      track: 'mv',
      clip: 'c1',
      side: 'in',
    });
    expect(r).toMatchObject({ ok: true, file: 'main', easing: 'other', ease: 'custom:other' });
    expect(c1(f.asset()).easeIn?.ease).toBe('custom:other');
    expect(f.undos()).toBe(1);
    expect(
      await f.run('timeline.assignEasing', {
        ease: 'custom:zzz',
        track: 'mv',
        clip: 'c1',
        side: 'in',
      }),
    ).toMatchObject({ ok: false, reason: 'bad-ease' });
    expect(
      await f.run('timeline.assignEasing', {
        ease: 'cubicInOut',
        track: 'mv',
        clip: 'nope',
        side: 'in',
      }),
    ).toMatchObject({ ok: false, reason: 'bad-target' });
  });
  it('assigns a key ease', async () => {
    const f = fixture();
    const r = await f.run('timeline.assignEasing', {
      ease: 'custom:other',
      track: 'mv',
      clip: 'c1',
      curve: 'transform.t:0',
      tick: 400,
    });
    expect(r).toMatchObject({ ok: true, easing: 'other' });
    expect(c1(f.asset()).curves[0]!.keys[1]).toMatchObject({
      interpolation: 'ease',
      ease: 'custom:other',
    });
  });
});
