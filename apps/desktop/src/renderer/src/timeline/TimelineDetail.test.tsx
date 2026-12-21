// @vitest-environment jsdom
// CE5c (decision 0033 D12): the detail row's tangent mode select and slope fields in a DOM. The
// ops are pure (edit-detail tests); here the fields are wired to the document: the mode switch
// keeps the shape, User has one slope, Break In / Out, Auto is read-only, mixed shows "—".
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { TimelineAsset } from '@render-riff/timeline';
import {
  applyTimelineSnapshot,
  createTimelineDocs,
  timelineDoc,
  timelineDocFile,
  type TimelineDocs,
} from './docs';
import { selectionDetail, tangentModeDetailOps } from './edit-detail';
import type { PanelSelection } from './edit-selection';
import { docsEditTarget } from './edit-target';
import { applyValid, gestureAsset } from './gesture-fixtures';
import type { KeyRef } from './gesture-refs';
import { TimelineDetail, useNumberEdit } from './TimelineDetail';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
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

const kx = (tick: number): KeyRef => ({
  trackId: 'mv',
  clipId: 'c1',
  curve: 'transform.t:0',
  tick,
});

function setup(
  sel: PanelSelection,
  userAt?: number,
  tweak?: (a: TimelineAsset) => void,
  hint?: (h: string) => void,
) {
  let asset0 = gestureAsset();
  // RC5: the row shows tangent fields only where they matter, so the fixture curve starts cubic
  const t0 = asset0.tracks[0]!;
  if (t0.kind === 'property') {
    for (const k of t0.clips[0]!.curves[0]!.keys)
      if (typeof k.value === 'number') k.interpolation = 'cubic';
  }
  tweak?.(asset0);
  if (userAt !== undefined)
    asset0 = applyValid(asset0, tangentModeDetailOps(asset0, [kx(userAt)], 'user'));
  const docs: TimelineDocs = createTimelineDocs({
    save: () => new Promise(() => {}),
    log: () => {},
    setTimer: () => 0,
    clearTimer: () => {},
  });
  applyTimelineSnapshot(docs, {
    seq: 1,
    timelines: [{ name: 'a', status: 'ok', timeline: asset0, rev: 1 }],
  });
  const target = docsEditTarget(docs, 'a');
  function Row() {
    const [, bump] = useState(0);
    const asset: TimelineAsset = timelineDoc(docs, 'a')!;
    const detail = selectionDetail(asset, sel)!;
    const numberEdit = useNumberEdit(target, () => bump((n) => n + 1));
    return (
      <TimelineDetail
        detail={detail}
        asset={asset}
        target={target}
        tpf={400}
        report={() => bump((n) => n + 1)}
        hint={hint}
        numberEdit={numberEdit}
      />
    );
  }
  act(() => root.render(<Row />));
  return docs;
}

const tid = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const pick = (select: string, value: string) => {
  act(() => tid(select)!.click());
  act(() => tid(`${select}-option-${value}`)!.click());
};
const typeSlope = (id: string, text: string) => {
  const e = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 });
  Object.defineProperty(e, 'pointerId', { value: 1 });
  act(() => void tid(id)!.dispatchEvent(e));
  const up = new MouseEvent('pointerup', { bubbles: true, cancelable: true, button: 0 });
  Object.defineProperty(up, 'pointerId', { value: 1 });
  act(() => void tid(id)!.dispatchEvent(up));
  const input = tid(id) as HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(
    () => void input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
  );
};
const keyAt = (docs: TimelineDocs, tick: number) => {
  const t = timelineDoc(docs, 'a')!.tracks[0]!;
  if (t.kind !== 'property') throw new Error('fixture');
  return t.clips[0]!.curves[0]!.keys.find((k) => k.tick === tick)!;
};

describe('detail row skipped hint (RC4)', () => {
  const stringKey = (a: TimelineAsset) => {
    const t = a.tracks[0]!;
    if (t.kind !== 'property') throw new Error('fixture');
    t.clips[0]!.curves[0]!.keys[1]!.value = 'x';
  };
  it('a tangent mode change that skips keys says how many were left alone', () => {
    const hints: string[] = [];
    setup({ keys: [kx(0), kx(400), kx(800)], clips: [] }, undefined, stringKey, (h) =>
      hints.push(h),
    );
    pick('timeline-detail-tangent-mode', 'user');
    expect(hints).toEqual(['1 key left alone (not numbers)']);
  });
  it('no skipped key, no hint', () => {
    const hints: string[] = [];
    setup({ keys: [kx(0), kx(800)], clips: [] }, undefined, undefined, (h) => hints.push(h));
    pick('timeline-detail-tangent-mode', 'user');
    expect(hints).toEqual([]);
  });
});

describe('detail row tangents (CE5c)', () => {
  it('Auto shows the resolved slope read-only; the mode select switches to User then Break', () => {
    const docs = setup({ keys: [kx(400)], clips: [] });
    expect(tid('timeline-detail-tangent-mode')!.getAttribute('data-value')).toBe('auto');
    expect(tid('timeline-detail-tangent-auto')).not.toBeNull();
    expect(tid('timeline-detail-tangent')).toBeNull();
    pick('timeline-detail-tangent-mode', 'user');
    expect(keyAt(docs, 400)).toMatchObject({ tangentMode: 'user' });
    expect(tid('timeline-detail-tangent')).not.toBeNull();
    expect(tid('timeline-detail-tangent-auto')).toBeNull();
    pick('timeline-detail-tangent-mode', 'break');
    expect(keyAt(docs, 400)).toMatchObject({ tangentMode: 'break' });
    expect(tid('timeline-detail-tangent-in')).not.toBeNull();
    expect(tid('timeline-detail-tangent-out')).not.toBeNull();
    pick('timeline-detail-tangent-mode', 'auto');
    expect(keyAt(docs, 400).tangentMode).toBeUndefined();
  });

  it('a typed slope is one edit in value per second (User one field, Break In / Out)', () => {
    const docs = setup({ keys: [kx(400)], clips: [] });
    pick('timeline-detail-tangent-mode', 'user');
    typeSlope('timeline-detail-tangent', '2.5');
    expect(keyAt(docs, 400)).toMatchObject({ tangentMode: 'user', tangent: 2.5 });
    pick('timeline-detail-tangent-mode', 'break');
    typeSlope('timeline-detail-tangent-in', '-1');
    typeSlope('timeline-detail-tangent-out', '4');
    expect(keyAt(docs, 400)).toMatchObject({ inTangent: -1, outTangent: 4 });
  });

  it('several keys: the mode applies to all; mixed shows an empty select', () => {
    const docs = setup({ keys: [kx(0), kx(400)], clips: [] });
    expect(tid('timeline-detail-tangent-mode')!.getAttribute('data-value')).toBe('auto');
    expect(tid('timeline-detail-tangent')).toBeNull();
    pick('timeline-detail-tangent-mode', 'user');
    expect(keyAt(docs, 0).tangentMode).toBe('user');
    expect(keyAt(docs, 400).tangentMode).toBe('user');
  });

  it('mixed modes read "—" and a pick sets all', () => {
    const docs = setup({ keys: [kx(0), kx(400)], clips: [] }, 400);
    const sel = tid('timeline-detail-tangent-mode')!;
    expect(sel.getAttribute('data-value')).toBe('');
    expect(sel.textContent).toBe('—');
    pick('timeline-detail-tangent-mode', 'user');
    expect(keyAt(docs, 0).tangentMode).toBe('user');
  });
});

describe('RC2 wording (review L6)', () => {
  it('a single key is named by its row label, not the raw curve id', () => {
    setup({ keys: [kx(400)], clips: [] });
    expect(tid('timeline-detail')!.textContent).toMatch(/^Position x @ \d+/);
  });
  it('mixed interpolation and ease read "—"', () => {
    setup({ keys: [kx(0), kx(400)], clips: [] }, undefined, (a) => {
      const t = a.tracks[0]!;
      if (t.kind !== 'property') throw new Error('fixture');
      const keys = t.clips[0]!.curves[0]!.keys;
      keys[0]!.interpolation = 'cubic';
      keys[1]!.interpolation = 'linear';
    });
    expect(tid('timeline-detail-interpolation')!.textContent).toBe('—');
  });
});

describe('detail row shows only effective tangent parameters (RC5)', () => {
  const setInterp =
    (...modes: Array<'cubic' | 'linear' | 'constant'>) =>
    (a: TimelineAsset) => {
      const t = a.tracks[0]!;
      if (t.kind !== 'property') throw new Error('fixture');
      t.clips[0]!.curves[0]!.keys.forEach((k, i) => {
        if (modes[i]) k.interpolation = modes[i]!;
      });
    };
  const breakAt = (tick: number) => (a: TimelineAsset) => {
    const t = a.tracks[0]!;
    if (t.kind !== 'property') throw new Error('fixture');
    t.clips[0]!.curves[0]!.keys.find((k) => k.tick === tick)!.tangentMode = 'break';
  };
  it('Break on a cubic inner key: In and Out both', () => {
    setup({ keys: [kx(400)], clips: [] }, undefined, breakAt(400));
    expect(tid('timeline-detail-tangent-in')).not.toBeNull();
    expect(tid('timeline-detail-tangent-out')).not.toBeNull();
  });
  it('Break, previous key linear: only Out', () => {
    setup({ keys: [kx(400)], clips: [] }, undefined, (a) => {
      setInterp('linear', 'cubic')(a);
      breakAt(400)(a);
    });
    expect(tid('timeline-detail-tangent-in')).toBeNull();
    expect(tid('timeline-detail-tangent-out')).not.toBeNull();
  });
  it('Break, this key linear: only In', () => {
    setup({ keys: [kx(400)], clips: [] }, undefined, (a) => {
      setInterp('cubic', 'linear')(a);
      breakAt(400)(a);
    });
    expect(tid('timeline-detail-tangent-in')).not.toBeNull();
    expect(tid('timeline-detail-tangent-out')).toBeNull();
  });
  it('first key cubic: Out only; last key: In only', () => {
    setup({ keys: [kx(0)], clips: [] }, undefined, breakAt(0));
    expect(tid('timeline-detail-tangent-in')).toBeNull();
    expect(tid('timeline-detail-tangent-out')).not.toBeNull();
    act(() => root.unmount());
    root = createRoot(host);
    setup({ keys: [kx(8000)], clips: [] }, undefined, breakAt(8000));
    expect(tid('timeline-detail-tangent-in')).not.toBeNull();
    expect(tid('timeline-detail-tangent-out')).toBeNull();
  });
  it('no effective side: the select is replaced by a muted reason', () => {
    setup({ keys: [kx(0)], clips: [] }, undefined, setInterp('linear', 'linear'));
    expect(tid('timeline-detail-tangent-mode')).toBeNull();
    expect(tid('timeline-detail-no-curve')!.textContent).toBe(
      'No curve here (Linear after, first key)',
    );
  });
  it('a lone key has no curve at all', () => {
    // channel 1 holds a single key
    setup({ keys: [{ ...kx(400), curve: 'transform.t:1' }], clips: [] });
    expect(tid('timeline-detail-no-curve')!.textContent).toBe('No curve here (only key)');
  });
  it('several keys: the select stays when any selected key has an effective side', () => {
    setup(
      { keys: [kx(0), kx(8000)], clips: [] },
      undefined,
      setInterp('linear', 'linear', 'linear', 'linear'),
    );
    expect(tid('timeline-detail-tangent-mode')).toBeNull();
    act(() => root.unmount());
    root = createRoot(host);
    setup(
      { keys: [kx(0), kx(8000)], clips: [] },
      undefined,
      setInterp('cubic', 'linear', 'linear', 'linear'),
    );
    expect(tid('timeline-detail-tangent-mode')).not.toBeNull();
  });
});

// UX1 (second hands-on H1, decision 0017 "no layout change on state"): every field of a key row
// keeps a fixed slot. jsdom has no layout, so the layout model is the row's direct children: the
// ordered slot ids never change with the state, each control lives in its own slot, and the CSS
// gives every slot a fixed width, so a control's x is a function of its slot only.
describe('detail row slots never move (UX1)', () => {
  const props =
    (modes: Array<'cubic' | 'linear' | 'constant' | 'ease'>, tm?: string) => (a: TimelineAsset) => {
      const t = a.tracks[0]!;
      if (t.kind !== 'property') throw new Error('fixture');
      t.clips[0]!.curves[0]!.keys.forEach((k, i) => {
        if (modes[i]) k.interpolation = modes[i]!;
        if (modes[i] === 'ease') k.ease = 'sineInOut';
        if (tm && k.tick === 400) k.tangentMode = tm as 'user' | 'break';
      });
    };
  const slotIds = () =>
    [...tid('timeline-detail')!.children].map((c) => (c as HTMLElement).dataset.slot ?? '?');
  const slotOf = (id: string) => tid(id)!.closest('[data-slot]')!.getAttribute('data-slot');
  const cases: Array<
    [string, Array<'cubic' | 'linear' | 'constant' | 'ease'>, string | undefined]
  > = [
    ['linear', ['linear', 'linear', 'linear'], undefined],
    ['ease', ['ease', 'ease', 'ease'], undefined],
    ['cubic auto', ['cubic', 'cubic', 'cubic'], undefined],
    ['cubic user', ['cubic', 'cubic', 'cubic'], 'user'],
    ['cubic break', ['cubic', 'cubic', 'cubic'], 'break'],
    ['break, previous linear (Out only)', ['linear', 'cubic', 'cubic'], 'break'],
    ['break, this key linear (In only)', ['cubic', 'linear', 'cubic'], 'break'],
  ];
  it('the slot ids are the same for every interpolation and RC5 case', () => {
    const seen: string[][] = [];
    for (const [, modes, tm] of cases) {
      act(() => root.render(<></>));
      setup({ keys: [kx(400)], clips: [] }, undefined, props(modes, tm));
      seen.push(slotIds());
    }
    // the cases with no effective tangent side end in the muted reason, which replaces the
    // tangent slots; all others share one full list
    const full = seen.filter((s) => s.includes('tangent-mode'));
    expect(full.length).toBeGreaterThanOrEqual(5);
    for (const s of full) expect(s).toEqual(full[0]);
    expect(full[0]).toEqual(
      expect.arrayContaining(['interp', 'ease', 'tangent-mode', 'slope-a', 'slope-b']),
    );
    for (const s of seen)
      expect(s.slice(0, s.indexOf('ease') + 1)).toEqual(
        full[0]!.slice(0, full[0]!.indexOf('ease') + 1),
      );
  });
  it('the ease select is always there: disabled with "—" unless Ease', () => {
    setup({ keys: [kx(400)], clips: [] }, undefined, props(['linear', 'linear', 'linear']));
    expect(tid('timeline-detail-ease')!.hasAttribute('disabled')).toBe(true);
    expect(tid('timeline-detail-ease')!.textContent).toBe('—');
    act(() => root.render(<></>));
    setup({ keys: [kx(400)], clips: [] }, undefined, props(['ease', 'ease', 'ease']));
    expect(tid('timeline-detail-ease')!.hasAttribute('disabled')).toBe(false);
  });
  it('a control stays in its slot whatever the mode (slope: slope-a, Out: slope-b)', () => {
    setup({ keys: [kx(400)], clips: [] }, undefined, props(['cubic', 'cubic', 'cubic'], 'user'));
    expect(slotOf('timeline-detail-tangent')).toBe('slope-a');
    act(() => root.render(<></>));
    setup({ keys: [kx(400)], clips: [] }, undefined, props(['cubic', 'cubic', 'cubic'], 'break'));
    expect(slotOf('timeline-detail-tangent-in')).toBe('slope-a');
    expect(slotOf('timeline-detail-tangent-out')).toBe('slope-b');
    act(() => root.render(<></>));
    // In hidden: Out keeps slope-b
    setup({ keys: [kx(400)], clips: [] }, undefined, props(['linear', 'cubic', 'cubic'], 'break'));
    expect(tid('timeline-detail-tangent-in')).toBeNull();
    expect(slotOf('timeline-detail-tangent-out')).toBe('slope-b');
    expect(slotIds()).toContain('slope-a');
  });
  it('every slot has a fixed width in the CSS (no content-sized slot)', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const css = readFileSync(join(import.meta.dirname, '../kit/kit.css'), 'utf8');
    const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].map((m) => ({
      sel: m[1]!,
      body: m[2]!,
    }));
    for (const id of ['value', 'interp', 'ease', 'tangent-mode', 'slope-a', 'slope-b']) {
      const rule = rules.find((r) => r.sel.includes(`.rr-tl-detail-slot[data-slot='${id}']`));
      expect(rule, id).toBeDefined();
      expect(rule!.body, id).toMatch(/width:\s*(var|calc)\(/);
    }
  });
});

// LS3 (f2-w2 draft): the clip section's Speed / Loop / Loop length fields. Each change is one
// undo step; the section's controls keep their order for every clip kind and loop state (H1).
describe('clip speed / loop fields (LS3)', () => {
  const c1 = { keys: [], clips: [{ trackId: 'mv', clipId: 'c1' }] };
  const clipOf = (docs: TimelineDocs, id = 'c1') =>
    (
      timelineDoc(docs, 'a')!.tracks[0] as unknown as {
        clips: { id: string; duration: number; speed?: number; loop?: { ticks: number } }[];
      }
    ).clips.find((c) => c.id === id)!;
  const undos = (docs: TimelineDocs) => timelineDocFile(docs, 'a')!.history!.undo.length;
  const value = (id: string) => tid(id)!.getAttribute('aria-valuenow');
  const off = (id: string) =>
    tid(id)!.hasAttribute('disabled') || tid(id)!.getAttribute('aria-disabled') === 'true';

  it('a typed speed keeps the content: the length follows; one undo step', () => {
    const docs = setup(c1);
    expect(value('timeline-detail-speed')).toBe('1');
    typeSlope('timeline-detail-speed', '2');
    expect(clipOf(docs)).toMatchObject({ speed: 2, duration: 4000 });
    expect(undos(docs)).toBe(1);
    // refused (overlap with c2): nothing changes
    typeSlope('timeline-detail-speed', '0.25');
    expect(clipOf(docs)).toMatchObject({ speed: 2, duration: 4000 });
    expect(undos(docs)).toBe(1);
  });

  it('Loop on takes the last key tick; the length field is in frames; Loop off clears', () => {
    const docs = setup(c1);
    expect(off('timeline-detail-loop-length')).toBe(true);
    act(() => tid('timeline-detail-loop')!.click());
    expect(clipOf(docs).loop).toEqual({ ticks: 8000 });
    expect(value('timeline-detail-loop-length')).toBe('20');
    typeSlope('timeline-detail-loop-length', '5');
    expect(clipOf(docs).loop).toEqual({ ticks: 2000 });
    act(() => tid('timeline-detail-loop')!.click());
    expect(clipOf(docs).loop).toBeUndefined();
    expect(undos(docs)).toBe(3);
  });

  it('the controls keep their order for curve / activation clips and loop on / off (H1)', () => {
    const order = () =>
      [...tid('timeline-detail')!.querySelectorAll('[data-testid^="timeline-detail-"]')].map((e) =>
        e.getAttribute('data-testid'),
      );
    setup(c1);
    const plain = order();
    expect(plain).toEqual(
      expect.arrayContaining([
        'timeline-detail-speed',
        'timeline-detail-loop',
        'timeline-detail-loop-length',
      ]),
    );
    act(() => tid('timeline-detail-loop')!.click());
    expect(order()).toEqual(plain);
    act(() => root.render(<></>));
    setup({ keys: [], clips: [{ trackId: 'act', clipId: 'a1' }] });
    expect(order()).toEqual(plain);
    expect(off('timeline-detail-speed')).toBe(true);
  });
});
