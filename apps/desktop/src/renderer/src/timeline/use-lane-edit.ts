/**
 * TB7b (decision 0029 §7): the pointer on the Timeline lanes and ruler. The lanes are a canvas, so
 * a press is resolved by the view model's `hitTest`, then `planPress` says what it selects and
 * which drag it starts (keys / clip move / resize / ease handle; a marquee on an empty lane); a
 * press on the ruler at the end line drags the duration. A drag is one replace transaction
 * (`edit-drag.ts`): moves are applied at most once per animation frame, pointerup commits,
 * Escape cancels (start document and selection back), a lost pointer capture keeps what was done.
 * A drag belongs to the document it began on: when the panel unmounts or shows another file
 * mid-drag, it is cancelled there (an open transaction would leave that file busy).
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
} from 'react';
import type { TimelineAsset } from '@render-riff/timeline';
import { cancelDrag, endDrag, moveDrag, startDrag, type Drag } from './edit-drag';
import {
  keysInRect,
  marqueeSelection,
  planPress,
  selectMods,
  type LaneRect,
  type PanelSelection,
  type SelectMods,
} from './edit-selection';
import type { EditTarget } from './edit-target';
import { hitTest, tickToX, xToTick, type FlatRow, type Viewport } from './view-model';

/** How close (px) to the end line a ruler press drags the duration. */
export const DURATION_HANDLE_PX = 6;

const IS_MAC = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform);

type Live = {
  rows: readonly FlatRow[];
  viewport: Viewport;
  rowH: number;
  scrollTop: number;
  asset: TimelineAsset;
  selection: PanelSelection;
};

type Press =
  | {
      kind: 'drag';
      id: number;
      /** The document the drag began on (the panel's target may change mid-drag). */
      target: EditTarget;
      drag: Drag;
      clips: PanelSelection['clips'];
      tick: number | null;
    }
  | { kind: 'marquee'; id: number; base: PanelSelection; mods: SelectMods; rect: LaneRect };

export type LaneEdit = {
  /** The marquee in lane coordinates (scrolled: y from the first row), null when none. */
  marquee: LaneRect | null;
  /** A drag is at a position it cannot apply. */
  invalid: boolean;
  /** A press is active (a drag or a marquee): the panel arms its Escape listener on this. */
  dragging: boolean;
  lanes: {
    onPointerDown: (e: PointerEvent<HTMLElement>) => void;
    onPointerMove: (e: PointerEvent<HTMLElement>) => void;
    onPointerUp: (e: PointerEvent<HTMLElement>) => void;
    onPointerCancel: (e: PointerEvent<HTMLElement>) => void;
    onLostPointerCapture: (e: PointerEvent<HTMLElement>) => void;
  };
  /** The ruler: a press at the end line drags the duration (the rest as the lanes). */
  ruler: LaneEdit['lanes'];
  /** Escape during a drag or a marquee: cancel. True when it did. */
  cancel: () => boolean;
};

export function useLaneEdit(
  target: EditTarget | null,
  live: Live,
  setSelection: (s: PanelSelection) => void,
  report: (problem: string | null) => void,
): LaneEdit {
  const liveRef = useRef(live);
  useLayoutEffect(() => {
    liveRef.current = live;
  });
  const press = useRef<Press | null>(null);
  const raf = useRef(0);
  const [marquee, setMarquee] = useState<LaneRect | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [dragging, setDragging] = useState(false);

  const local = (e: PointerEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top + liveRef.current.scrollTop };
  };

  // apply the newest pointer position (at most once per animation frame)
  const flush = useCallback(() => {
    raf.current = 0;
    const p = press.current;
    if (!p) return;
    const l = liveRef.current;
    if (p.kind === 'drag') {
      if (p.tick === null) return;
      const tick = p.tick;
      p.tick = null;
      if (!moveDrag(p.target, p.drag, tick)) return;
      setInvalid(p.drag.invalid);
      setSelection({ keys: p.drag.selection, clips: p.clips });
      report(p.drag.invalid ? p.drag.problem : null);
    } else {
      const refs = keysInRect(l.asset, l.rows, l.viewport, l.rowH, p.rect);
      setSelection(marqueeSelection(p.base, refs, p.mods));
    }
  }, [setSelection, report]);
  const schedule = () => {
    if (!raf.current) raf.current = requestAnimationFrame(flush);
  };
  useEffect(() => () => cancelAnimationFrame(raf.current), []);
  // unmounted, or another file shown, mid-press: cancel the drag on its own document (the
  // pointer capture is gone with the element or belongs to the other file's view)
  useEffect(
    () => () => {
      const p = press.current;
      if (!p) return;
      press.current = null;
      cancelAnimationFrame(raf.current);
      raf.current = 0;
      if (p.kind === 'drag') cancelDrag(p.target, p.drag);
      setMarquee(null);
      setInvalid(false);
      setDragging(false);
    },
    [target],
  );

  const finish = (commit: boolean) => {
    const p = press.current;
    if (!p) return;
    cancelAnimationFrame(raf.current);
    if (commit) flush();
    raf.current = 0;
    press.current = null;
    if (p.kind === 'drag') {
      if (commit) {
        const r = endDrag(p.target, p.drag);
        setSelection({ keys: r.selection, clips: p.clips });
        report(r.problem);
      } else {
        setSelection({ keys: cancelDrag(p.target, p.drag), clips: p.clips });
        report(null);
      }
      setInvalid(false);
    } else setMarquee(null);
    setDragging(false);
  };

  const begin = (
    e: PointerEvent<HTMLElement>,
    plan: ReturnType<typeof planPress>,
    tick: number,
    at: { x: number; y: number },
  ) => {
    if (!target) return;
    if (plan.kind === 'select') return setSelection(plan.selection);
    e.currentTarget.setPointerCapture?.(e.pointerId);
    if (plan.kind === 'marquee') {
      const mods = selectMods(e, IS_MAC);
      press.current = {
        kind: 'marquee',
        id: e.pointerId,
        base: plan.base,
        mods,
        rect: { x0: at.x, y0: at.y, x1: at.x, y1: at.y },
      };
      setSelection(plan.base);
      setMarquee(press.current.rect);
      setDragging(true);
      return;
    }
    setSelection(plan.selection);
    const drag = startDrag(target, plan.spec, tick, plan.selection.keys, plan.label);
    if (!drag) return report('Cannot edit now (another edit is open)');
    press.current = {
      kind: 'drag',
      id: e.pointerId,
      target,
      drag,
      clips: plan.selection.clips,
      tick: null,
    };
    setDragging(true);
    report(null);
  };

  const lanes: LaneEdit['lanes'] = {
    onPointerDown: (e) => {
      const l = liveRef.current;
      if (!target || e.button !== 0 || press.current || l.rowH <= 0) return;
      const at = local(e);
      const hit = hitTest({ rows: l.rows, viewport: l.viewport, rowHeight: l.rowH, ...at });
      const plan = planPress(l.asset, hit, l.selection, selectMods(e, IS_MAC));
      begin(e, plan, xToTick(l.viewport, at.x), at);
    },
    onPointerMove: (e) => {
      const p = press.current;
      if (!p || p.id !== e.pointerId) return;
      const at = local(e);
      if (p.kind === 'drag') p.tick = xToTick(liveRef.current.viewport, at.x);
      else {
        p.rect = { ...p.rect, x1: at.x, y1: at.y };
        setMarquee(p.rect);
      }
      schedule();
    },
    onPointerUp: (e) => {
      if (press.current?.id === e.pointerId) finish(true);
    },
    onPointerCancel: (e) => {
      if (press.current?.id === e.pointerId) finish(false);
    },
    // the capture was taken away without a pointerup: keep what was done (as the NumberField)
    onLostPointerCapture: (e) => {
      if (press.current?.id === e.pointerId) finish(true);
    },
  };

  const ruler: LaneEdit['ruler'] = {
    ...lanes,
    onPointerDown: (e) => {
      const l = liveRef.current;
      if (!target || e.button !== 0 || press.current) return;
      const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
      if (Math.abs(x - tickToX(l.viewport, l.asset.duration)) > DURATION_HANDLE_PX) return;
      begin(
        e,
        { kind: 'drag', spec: { kind: 'duration' }, selection: l.selection, label: 'Duration' },
        xToTick(l.viewport, x),
        { x, y: 0 },
      );
    },
  };

  const cancel = () => {
    if (press.current?.kind !== 'drag') {
      if (!press.current) return false;
      const p = press.current;
      press.current = null;
      cancelAnimationFrame(raf.current);
      raf.current = 0;
      setMarquee(null);
      setDragging(false);
      setSelection(p.base);
      return true;
    }
    finish(false);
    return true;
  };

  return { marquee, invalid, dragging, lanes, ruler, cancel };
}
