// @vitest-environment jsdom
// CE5c (decision 0033 D12): the detail row's tangent mode select and slope fields in a DOM. The
// ops are pure (edit-detail tests); here the fields are wired to the document: the mode switch
// keeps the shape, User has one slope, Break In / Out, Auto is read-only, mixed shows "—".
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { TimelineAsset } from '@render-riff/timeline';
import { applyTimelineSnapshot, createTimelineDocs, timelineDoc, type TimelineDocs } from './docs';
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
