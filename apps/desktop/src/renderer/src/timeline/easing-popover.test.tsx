// @vitest-environment jsdom
// EE2b: the custom easing popover from the detail row's ease Select, in a DOM over a real
// `TimelineDocs`: New (create + assign, one undo step), Edit, key drag (one undo step with the key
// it added), rename with reference rewrite, delete with a replacement, refusals in the popover, and
// the state rules (easing gone by undo, selection moved, busy document).
import { act, useEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { TimelineAsset, TimelineKey } from '@render-riff/timeline';
import {
  applyTimelineSnapshot,
  beginTimelineDocTx,
  createTimelineDocs,
  subscribeTimelineDocs,
  timelineDoc,
  undoTimelineDoc,
  type TimelineDocs,
} from './docs';
import { selectionDetail } from './edit-detail';
import type { PanelSelection } from './edit-selection';
import { docsEditTarget } from './edit-target';
import { gestureAsset } from './gesture-fixtures';
import type { KeyRef } from './gesture-refs';
import { TimelineDetail, useNumberEdit } from './TimelineDetail';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  Element.prototype.setPointerCapture ??= () => {};
  // the canvas box is never laid out in jsdom: the popover uses its fallback size
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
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
const KEY_SEL: PanelSelection = { keys: [kx(400)], clips: [] };
const CLIP_SEL: PanelSelection = { keys: [], clips: [{ trackId: 'mv', clipId: 'c1' }] };

let setSel: (s: PanelSelection) => void = () => {};

function setup(sel: PanelSelection, tweak?: (a: TimelineAsset) => void) {
  const asset0 = gestureAsset();
  const t0 = asset0.tracks[0]!;
  if (t0.kind === 'property')
    for (const k of t0.clips[0]!.curves[0]!.keys) {
      k.interpolation = 'ease';
      k.ease = 'sineInOut';
    }
  tweak?.(asset0);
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
  const problems: (string | null)[] = [];
  function Row() {
    const [, bump] = useState(0);
    const [s, set] = useState(sel);
    setSel = set;
    useEffect(() => subscribeTimelineDocs(docs, () => bump((n) => n + 1)), []);
    const asset: TimelineAsset = timelineDoc(docs, 'a')!;
    const detail = selectionDetail(asset, s)!;
    const numberEdit = useNumberEdit(target, () => bump((n) => n + 1));
    return (
      <TimelineDetail
        detail={detail}
        asset={asset}
        target={target}
        tpf={400}
        report={(p) => problems.push(p)}
        numberEdit={numberEdit}
      />
    );
  }
  act(() => root.render(<Row />));
  return { docs, problems };
}

const tid = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const pick = (select: string, value: string) => {
  act(() => tid(select)!.click());
  act(() => tid(`${select}-option-${value}`)!.click());
};
const doc = (docs: TimelineDocs) => timelineDoc(docs, 'a')!;
const key400 = (docs: TimelineDocs): TimelineKey => {
  const t = doc(docs).tracks[0]!;
  if (t.kind !== 'property') throw new Error('fixture');
  return t.clips[0]!.curves[0]!.keys.find((k) => k.tick === 400)!;
};
const typeName = (text: string) => {
  const input = tid('easing-name') as HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(
    () => void input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
  );
};
const pointer = (type: string, x: number, y: number, init: MouseEventInit = {}) => {
  const e = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    clientX: x,
    clientY: y,
    ...init,
  });
  Object.defineProperty(e, 'pointerId', { value: 1 });
  act(() => void tid('easing-canvas')!.dispatchEvent(e));
};
const problemText = () => tid('easing-problem')!.textContent;

// the fallback canvas (200 px, pad 12) shows the default S (y -0.1..1.1): (0.5, 0.5) is (100, 100)
const MID = 100;

describe('ease Select entries (EE2b)', () => {
  it('lists the custom easings and New; Edit only for a selected custom easing', () => {
    setup(KEY_SEL, (a) => {
      a.easings = {
        snap: {
          keys: [
            { x: 0, y: 0, interpolation: 'linear' },
            { x: 1, y: 1, interpolation: 'linear' },
          ],
        },
      };
    });
    act(() => tid('timeline-detail-ease')!.click());
    expect(tid('timeline-detail-ease-option-custom:snap')!.textContent).toBe('snap');
    expect(tid('timeline-detail-ease-option-__new-easing__')).not.toBeNull();
    expect(tid('timeline-detail-ease-option-__edit-easing__')).toBeNull();
    act(() => tid('timeline-detail-ease-option-custom:snap')!.click());
    act(() => tid('timeline-detail-ease')!.click());
    act(() => tid('timeline-detail-ease-option-__edit-easing__')!.click());
    expect(tid('easing-popover')!.getAttribute('aria-label')).toBe('Easing snap');
  });
});

describe('New custom easing (EE2b)', () => {
  it('creates and assigns in one undo step and opens the popover; undo closes it', () => {
    const { docs } = setup(KEY_SEL);
    pick('timeline-detail-ease', '__new-easing__');
    expect(key400(docs).ease).toBe('custom:ease');
    expect(doc(docs).easings?.ease?.keys).toHaveLength(2);
    expect(tid('easing-popover')).not.toBeNull();
    expect(tid('timeline-detail-ease')!.dataset.value).toBe('custom:ease');
    act(() => void undoTimelineDoc(docs, 'a'));
    expect(doc(docs).easings).toBeUndefined();
    expect(key400(docs).ease).toBe('sineInOut');
    expect(tid('easing-popover')).toBeNull();
  });
  it('a clip ease out gets the new easing', () => {
    const { docs } = setup(CLIP_SEL);
    pick('timeline-detail-ease-out-curve', '__new-easing__');
    const t = doc(docs).tracks[0]!;
    expect(t.kind === 'property' && t.clips[0]!.easeOut).toEqual({
      ticks: 400,
      ease: 'custom:ease',
    });
    expect(tid('easing-popover')).not.toBeNull();
  });
});

describe('easing popover canvas (EE2b)', () => {
  it('Alt+click adds a key and its drag is one undo step', () => {
    const { docs } = setup(KEY_SEL);
    pick('timeline-detail-ease', '__new-easing__');
    pointer('pointerdown', MID, MID, { altKey: true });
    pointer('pointermove', MID + 20, MID - 20);
    pointer('pointermove', MID + 30, MID - 30);
    pointer('pointerup', MID + 30, MID - 30);
    const keys = doc(docs).easings!.ease!.keys;
    expect(keys).toHaveLength(3);
    expect(keys[1]!.x).toBeGreaterThan(0.6);
    act(() => void undoTimelineDoc(docs, 'a'));
    expect(doc(docs).easings!.ease!.keys).toHaveLength(2);
    expect(tid('easing-popover')).not.toBeNull();
  });
  it('Delete removes the selected inner key; an end key is refused in the popover', () => {
    const { docs } = setup(KEY_SEL);
    pick('timeline-detail-ease', '__new-easing__');
    pointer('pointerdown', MID, MID, { altKey: true });
    pointer('pointerup', MID, MID);
    expect(doc(docs).easings!.ease!.keys).toHaveLength(3);
    const canvas = tid('easing-canvas')!;
    act(
      () =>
        void canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true })),
    );
    expect(doc(docs).easings!.ease!.keys).toHaveLength(2);
    // the selection moved to key 0 (an end key): deleting it is refused with EE1's message
    act(
      () =>
        void canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true })),
    );
    expect(problemText()).not.toBe('');
  });
  it('an edit while another edit holds the document is refused (busy)', () => {
    const { docs } = setup(KEY_SEL);
    pick('timeline-detail-ease', '__new-easing__');
    expect(beginTimelineDocTx(docs, 'a', 'replace', 'lane drag')).toBe(true);
    pointer('pointerdown', MID, MID, { altKey: true });
    expect(problemText()).toMatch(/another edit/);
    expect(doc(docs).easings!.ease!.keys).toHaveLength(2);
  });
});

describe('popover state per opening (EER)', () => {
  it('opening Edit on another easing starts from a fresh popover (no leftover delete confirm)', () => {
    const lin = {
      keys: [
        { x: 0, y: 0, interpolation: 'linear' as const },
        { x: 1, y: 1, interpolation: 'linear' as const },
      ],
    };
    setup(KEY_SEL, (a) => {
      a.easings = { one: lin, two: lin };
    });
    pick('timeline-detail-ease', 'custom:one');
    pick('timeline-detail-ease', '__edit-easing__');
    expect(tid('easing-popover')!.getAttribute('aria-label')).toBe('Easing one');
    act(() => tid('easing-delete')!.click());
    expect(tid('easing-delete-confirm')).not.toBeNull();
    pick('timeline-detail-ease', 'custom:two');
    pick('timeline-detail-ease', '__edit-easing__');
    expect(tid('easing-popover')!.getAttribute('aria-label')).toBe('Easing two');
    expect(tid('easing-delete-confirm')).toBeNull();
  });
});

describe('rename and delete (EE2b)', () => {
  it('rename rewrites the references; a bad or taken name is refused in the popover', () => {
    const { docs } = setup(KEY_SEL, (a) => {
      a.easings = {
        taken: {
          keys: [
            { x: 0, y: 0, interpolation: 'linear' },
            { x: 1, y: 1, interpolation: 'linear' },
          ],
        },
      };
    });
    pick('timeline-detail-ease', '__new-easing__');
    typeName('taken');
    expect(problemText()).toMatch(/taken/);
    typeName('__proto__');
    expect(problemText()).toMatch(/__proto__/);
    typeName('bounce');
    expect(key400(docs).ease).toBe('custom:bounce');
    expect(doc(docs).easings!.ease).toBeUndefined();
    expect(tid('easing-popover')!.getAttribute('aria-label')).toBe('Easing bounce');
  });
  it('delete asks for the replacement and is one undo step', () => {
    const { docs } = setup(KEY_SEL);
    pick('timeline-detail-ease', '__new-easing__');
    act(() => tid('easing-delete')!.click());
    expect(tid('easing-replace-with')!.dataset.value).toBe('sineInOut');
    pick('easing-replace-with', 'linear');
    act(() => tid('easing-delete-confirm-button')!.click());
    expect(key400(docs).ease).toBe('linear');
    expect(doc(docs).easings).toBeUndefined();
    expect(tid('easing-popover')).toBeNull();
    act(() => void undoTimelineDoc(docs, 'a'));
    expect(key400(docs).ease).toBe('custom:ease');
  });
});

describe('popover state rules (EE2b)', () => {
  it('closes when the selection moves to another field', () => {
    setup(KEY_SEL);
    pick('timeline-detail-ease', '__new-easing__');
    expect(tid('easing-popover')).not.toBeNull();
    act(() => setSel({ keys: [kx(800)], clips: [] }));
    expect(tid('easing-popover')).toBeNull();
  });
  it('mixed eases over several keys: the Select is empty and New assigns all', () => {
    const { docs } = setup({ keys: [kx(0), kx(400)], clips: [] }, (a) => {
      const t = a.tracks[0]!;
      if (t.kind === 'property') t.clips[0]!.curves[0]!.keys[0]!.ease = 'linear';
    });
    expect(tid('timeline-detail-ease')!.dataset.value).toBe('');
    pick('timeline-detail-ease', '__new-easing__');
    const t = doc(docs).tracks[0]!;
    if (t.kind !== 'property') throw new Error('fixture');
    const keys = t.clips[0]!.curves[0]!.keys;
    expect([keys[0]!.ease, keys[1]!.ease]).toEqual(['custom:ease', 'custom:ease']);
    expect(tid('easing-popover')).not.toBeNull();
  });
});
