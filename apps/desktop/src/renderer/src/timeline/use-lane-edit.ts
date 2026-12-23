/**
 * TB7b (decision 0029 §7): the pointer on the Timeline lanes and ruler. The lanes are a canvas, so
 * a press is resolved by the view model's `hitTest`, then `planPress` says what it selects and
 * which drag it starts (keys / clip move / resize / ease handle; a marquee on an empty lane); a
 * press on the ruler at the end line drags the duration. A drag is one replace transaction
 * (`edit-drag.ts`): moves are applied at most once per animation frame, pointerup commits,
 * Escape cancels (start document and selection back), a lost pointer capture keeps what was done.
 * A drag belongs to the document it began on: when the panel unmounts or shows another file
 * mid-drag, it is cancelled there (an open transaction would leave that file busy).
 *
 * CE5b (decision 0033 D7 / D8 / D14): the Curves view's pointer (`curves`) goes the same way: a
 * press resolves through `hitCurves` and `planCurvesPress` (handle / key drag in one replace
 * transaction, Alt+click shape-kept insert as one undo step, box select in time x value); a
 * modifier pressed or released mid-drag re-runs the last pointer (`modsDrag`), applied in the same
 * animation frame as a move. The applied document and the drag's selection / invalid mark land in
 * one render (`flushSync` around the apply: the document comes through `useSyncExternalStore`).
 * A Record drag holds the file's transaction too, so the two refuse each other.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
} from 'react';
import { flushSync } from 'react-dom';
import type { TimelineAsset } from '@render-riff/timeline';
import { hitCurves, nearestCurveAt, type CurvesHitCycle } from './curve-hit';
import { yToValue, type CurveId, type CurvesScale, type ShownCurve } from './curve-view';
import { boxCurves, planCurvesPress } from './curves-press';
import { cancelDrag, endDrag, modsDrag, moveDrag, startDrag, type Drag } from './edit-drag';
import {
  keyRefsAt,
  keysInRect,
  marqueeSelection,
  planPress,
  selectMods,
  type LaneRect,
  type PanelSelection,
  type SelectMods,
} from './edit-selection';
import type { EditTarget } from './edit-target';
import {
  assetTicksPerFrame,
  boxSelectKeys,
  keyRefId,
  shapeKeptKeyOps,
  type GestureInput,
  type GestureMods,
  type GestureSpec,
  type ClipRef,
  type KeyRef,
} from './gesture';
import {
  keyPointFromClipHit,
  keyPointFromCurvesHit,
  keyPointFromDopeHit,
  keyPointOps,
  type KeyPoint,
} from './key-point';
import { hitTest, tickToX, xToTick, type FlatRow, type Viewport } from './view-model';

/** How close (px) to the end line a ruler press drags the duration. */
export const DURATION_HANDLE_PX = 6;

const IS_MAC = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform);

/** The Curves view a press in it needs (CE5b): its scale and the visible curves in draw order. */
export type CurvesLive = { scale: CurvesScale; visible: readonly ShownCurve[] };

type Live = {
  rows: readonly FlatRow[];
  viewport: Viewport;
  rowH: number;
  /**
   * Reads the row height token now (RC1, L4: the stylesheet may apply after the last render; a
   * press with `rowH` 0 reads it instead of being ignored). Returns 0 when it does not read.
   */
  readRowH?: () => number;
  scrollTop: number;
  asset: TimelineAsset;
  selection: PanelSelection;
  /** Set while the Curves view is shown. */
  curves?: CurvesLive | null;
};

type Press =
  | {
      kind: 'drag';
      id: number;
      /** The document the drag began on (the panel's target may change mid-drag). */
      target: EditTarget;
      drag: Drag;
      /** The refusals this drag has already written to the Console (one line per reason). */
      refused: Set<string>;
      clips: PanelSelection['clips'];
      /** The newest pointer not applied yet (null: none). */
      next: number | GestureInput | null;
      /** A Curves drag: its modifiers (a change re-runs the last pointer) and the view it began in. */
      curves: { mods: GestureMods; remod: boolean; scale: CurvesScale } | null;
    }
  | { kind: 'marquee'; id: number; base: PanelSelection; mods: SelectMods; rect: LaneRect }
  /** Curves box select (canvas px; the scale of the press). */
  | {
      kind: 'box';
      id: number;
      base: KeyRef[];
      mods: GestureMods;
      rect: LaneRect;
      scale: CurvesScale;
      curves: CurveId[];
      dirty: boolean;
    };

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
  /** CE5b: the Curves view's pointer (left button; the view keeps middle-drag panning). */
  curves: LaneEdit['lanes'];
  /** The Curves box select in canvas px, null when none. */
  box: LaneRect | null;
  /** The running Curves drag (its readout), null when none. */
  curveDrag: Drag | null;
  /** Escape during a drag or a marquee: cancel. True when it did. */
  cancel: () => boolean;
  /**
   * CE5c: a right-click at the pointer (`currentTarget` = the lane area, either view). When it is
   * on a key (Curves: or a handle) the key is selected unless it is already (so the menu acts on
   * the selection that holds it) and this returns true; else false.
   */
  pickKeyAt: (e: { clientX: number; clientY: number; currentTarget: HTMLElement }) => boolean;
  /**
   * CL3: what a pointer position over the Dope lanes is for the clip menus: a clip bar (body, edge
   * or ease handle; with its row index), a gap of a clip track (the track and the tick), or null
   * (a key, an event / binding row, another view, no document to edit).
   */
  clipHitAt: (e: {
    clientX: number;
    clientY: number;
    currentTarget: HTMLElement;
  }) => ClipHit | null;
  /**
   * UX3: what "Add key here" would key at the pointer (the empty lane of a channel row in Dope; a
   * curve line, or empty space with one curve to take, in Curves), else null (on a key, no
   * document to edit, a press running).
   */
  keyPointAt: (e: {
    clientX: number;
    clientY: number;
    currentTarget: HTMLElement;
  }) => KeyPoint | null;
  /**
   * UX5: what "Add key here" would key on a property row's clip bar in Dope (every channel at the
   * pointer's tick; the menu then offers it), else null.
   */
  clipKeyPointAt: (e: {
    clientX: number;
    clientY: number;
    currentTarget: HTMLElement;
  }) => KeyPoint | null;
  /** UX3: add the key(s) of `point` as one undo step and select them. */
  addKeyPoint: (point: KeyPoint) => void;
};

export type ClipHit =
  | {
      kind: 'clip';
      ref: ClipRef;
      rowIndex: number;
      start: number;
      duration: number;
      /** UX3: where on the bar the pointer is (the panel shows `ew-resize` on an edge). */
      zone: 'edge' | 'handle' | 'body';
    }
  | { kind: 'gap'; trackId: string; tick: number };

const sameKeys = (a: readonly KeyRef[], b: readonly KeyRef[]): boolean =>
  a === b || (a.length === b.length && a.every((r, i) => keyRefId(r) === keyRefId(b[i]!)));

const gestureMods = (e: {
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
}) => ({
  shift: e.shiftKey,
  mod: IS_MAC ? e.metaKey : e.ctrlKey,
  alt: e.altKey,
});

const sameMods = (a: GestureMods, b: GestureMods): boolean =>
  a.shift === b.shift && a.mod === b.mod && a.alt === b.alt;

export function useLaneEdit(
  target: EditTarget | null,
  live: Live,
  setSelection: (s: PanelSelection) => void,
  /** `log: false` shows the problem in the panel without another Console line. */
  report: (problem: string | null, log?: boolean) => void,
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
  const [box, setBox] = useState<LaneRect | null>(null);
  const [curveDrag, setCurveDrag] = useState<Drag | null>(null);
  /** The last Curves key click (a click at the same point cycles coincident keys, D7). */
  const cycle = useRef<CurvesHitCycle | null>(null);

  const local = (e: PointerEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top + liveRef.current.scrollTop };
  };

  /** Set the selection unless it holds the same keys and clips (no render for nothing). */
  const select = useCallback(
    (next: PanelSelection) => {
      const cur = liveRef.current.selection;
      if (
        sameKeys(cur.keys, next.keys) &&
        cur.clips.length === next.clips.length &&
        cur.clips.every((c, i) => c === next.clips[i])
      )
        return;
      setSelection(next);
    },
    [setSelection],
  );

  // apply the newest pointer position (at most once per animation frame); the document change
  // and the state below render together (CE5b: one render per applied move)
  const apply = useCallback(
    (p: Press) => {
      const l = liveRef.current;
      if (p.kind === 'drag') {
        let changed: boolean;
        if (p.next !== null) {
          const next = p.next;
          p.next = null;
          if (p.curves) p.curves.remod = false;
          changed = moveDrag(p.target, p.drag, next);
        } else if (p.curves?.remod) {
          p.curves.remod = false;
          changed = modsDrag(p.target, p.drag, p.curves.mods);
        } else return;
        if (!changed) return;
        setInvalid(p.drag.invalid);
        select({ keys: p.drag.selection, clips: p.clips });
        const problem = p.drag.invalid ? p.drag.problem : null;
        report(problem, problem !== null && !p.refused.has(problem));
        if (problem !== null) p.refused.add(problem);
      } else if (p.kind === 'marquee') {
        const refs = keysInRect(l.asset, l.rows, l.viewport, l.rowH, p.rect);
        setSelection(marqueeSelection(p.base, refs, p.mods));
      } else {
        if (!p.dirty) return;
        p.dirty = false;
        const { x0, y0, x1, y1 } = p.rect;
        const sel = boxSelectKeys(
          l.asset,
          p.curves,
          {
            tick0: xToTick(p.scale, x0),
            tick1: xToTick(p.scale, x1),
            value0: yToValue(p.scale, y0),
            value1: yToValue(p.scale, y1),
          },
          p.base,
          p.mods,
        );
        setBox(p.rect);
        select({ keys: sel, clips: [] });
      }
    },
    [setSelection, select, report],
  );
  const flush = useCallback(() => {
    raf.current = 0;
    const p = press.current;
    if (p) flushSync(() => apply(p));
  }, [apply]);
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
      setBox(null);
      setCurveDrag(null);
      setInvalid(false);
      setDragging(false);
    },
    [target],
  );

  // CE5b (0033 D3 / D4): a modifier pressed or released during a Curves drag re-runs the last
  // pointer with it (in the next animation frame, as a move)
  useEffect(() => {
    if (!dragging) return;
    const onKey = (e: KeyboardEvent) => {
      const p = press.current;
      if (p?.kind !== 'drag' || !p.curves) return;
      const mods = gestureMods(e);
      if (sameMods(mods, p.curves.mods)) return;
      p.curves.mods = mods;
      if (p.next !== null && typeof p.next !== 'number') p.next = { ...p.next, mods };
      else p.curves.remod = true;
      schedule();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onKey, true);
    };
    // `schedule` only reads refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dragging]);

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
      setCurveDrag(null);
    } else if (p.kind === 'marquee') setMarquee(null);
    else setBox(null);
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
    beginDrag(e, plan.spec, tick, plan.selection, plan.label, null);
  };

  const beginDrag = (
    e: PointerEvent<HTMLElement>,
    spec: GestureSpec,
    pointer: number | GestureInput,
    selection: PanelSelection,
    label: string,
    curves: { mods: GestureMods; scale: CurvesScale } | null,
  ) => {
    if (!target) return;
    const drag = startDrag(target, spec, pointer, selection.keys, label);
    if (!drag) return report('Cannot edit now (another edit is open)');
    press.current = {
      kind: 'drag',
      id: e.pointerId,
      target,
      drag,
      refused: new Set(),
      clips: selection.clips,
      next: null,
      curves: curves && { ...curves, remod: false },
    };
    setDragging(true);
    if (curves) setCurveDrag(drag);
    report(null);
  };

  const rowHNow = (l: Live) => (l.rowH > 0 ? l.rowH : (l.readRowH?.() ?? 0));

  const lanes: LaneEdit['lanes'] = {
    onPointerDown: (e) => {
      const l = liveRef.current;
      if (!target || e.button !== 0 || press.current) return;
      const rowH = rowHNow(l);
      if (rowH <= 0) return;
      const at = local(e);
      const hit = hitTest({ rows: l.rows, viewport: l.viewport, rowHeight: rowH, ...at });
      const plan = planPress(l.asset, hit, l.selection, selectMods(e, IS_MAC));
      begin(e, plan, xToTick(l.viewport, at.x), at);
    },
    onPointerMove: (e) => {
      const p = press.current;
      if (!p || p.id !== e.pointerId) return;
      const at = local(e);
      // (a Curves press never reads the Dope pointer: RC1, a view switch mid-press)
      if (p.kind === 'drag' && !p.curves) p.next = xToTick(liveRef.current.viewport, at.x);
      else if (p.kind === 'marquee') {
        p.rect = { ...p.rect, x1: at.x, y1: at.y };
        setMarquee(p.rect);
      } else return;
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

  // ---- CE5b: the Curves view ------------------------------------------------------------------
  const canvasAt = (e: PointerEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const inputAt = (s: CurvesScale, at: { x: number; y: number }, mods: GestureMods) => ({
    tick: xToTick(s, at.x),
    value: yToValue(s, at.y),
    mods,
  });

  const curves: LaneEdit['curves'] = {
    onPointerDown: (e) => {
      const l = liveRef.current;
      const c = l.curves;
      if (!target || !c || e.button !== 0 || press.current) return;
      const at = canvasAt(e);
      const mods = gestureMods(e);
      const hit = hitCurves({
        asset: l.asset,
        curves: c.visible,
        selection: l.selection.keys,
        scale: c.scale,
        ...at,
        cycle: cycle.current,
      });
      cycle.current = hit.kind === 'key' ? hit.cycle : null;
      const plan = planCurvesPress(hit, l.selection.keys, mods, c.scale);
      if (plan.kind === 'select') return select({ keys: plan.selection, clips: [] });
      if (plan.kind === 'insert') {
        const tpf = assetTicksPerFrame(l.asset);
        if (tpf === undefined) return report('the timeline time model is invalid');
        const r = shapeKeptKeyOps(l.asset, tpf, plan.curve, plan.tick);
        if (!r.ok) return report(r.message);
        const problem = target.apply(r.ops, 'Add key');
        report(problem);
        if (!problem) select({ keys: [r.key], clips: [] });
        return;
      }
      e.currentTarget.setPointerCapture?.(e.pointerId);
      if (plan.kind === 'box') {
        const rect = { x0: at.x, y0: at.y, x1: at.x, y1: at.y };
        press.current = {
          kind: 'box',
          id: e.pointerId,
          base: plan.base,
          mods,
          rect,
          scale: c.scale,
          curves: boxCurves(c.visible),
          dirty: false,
        };
        select({ keys: plan.base, clips: [] });
        setBox(rect);
        setDragging(true);
        return;
      }
      const selection = { keys: plan.selection, clips: [] };
      select(selection);
      beginDrag(e, plan.spec, inputAt(c.scale, at, mods), selection, plan.label, {
        mods,
        scale: c.scale,
      });
    },
    onPointerMove: (e) => {
      const p = press.current;
      if (!p || p.id !== e.pointerId) return;
      const at = canvasAt(e);
      // (a Dope press never reads the Curves pointer: RC1)
      if (p.kind === 'drag' && p.curves) {
        p.curves.mods = gestureMods(e);
        p.next = inputAt(p.curves.scale, at, p.curves.mods);
      } else if (p.kind === 'box') {
        p.rect = { ...p.rect, x1: at.x, y1: at.y };
        p.dirty = true;
      } else return;
      schedule();
    },
    onPointerUp: lanes.onPointerUp,
    onPointerCancel: lanes.onPointerCancel,
    onLostPointerCapture: lanes.onLostPointerCapture,
  };

  const cancel = () => {
    const p = press.current;
    if (!p) return false;
    if (p.kind === 'drag') {
      finish(false);
      return true;
    }
    press.current = null;
    cancelAnimationFrame(raf.current);
    raf.current = 0;
    setMarquee(null);
    setBox(null);
    setDragging(false);
    setSelection(p.kind === 'box' ? { keys: p.base, clips: [] } : p.base);
    return true;
  };

  const pickKeyAt: LaneEdit['pickKeyAt'] = (e) => {
    const l = liveRef.current;
    if (!target || press.current) return false;
    const r = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    let refs: KeyRef[] = [];
    if (l.curves) {
      const hit = hitCurves({
        asset: l.asset,
        curves: l.curves.visible,
        selection: l.selection.keys,
        scale: l.curves.scale,
        x,
        y,
        cycle: null,
      });
      if (hit.kind === 'key' || hit.kind === 'handle') refs = [hit.key];
    } else {
      const rowH = rowHNow(l);
      if (rowH <= 0) return false;
      const hit = hitTest({
        rows: l.rows,
        viewport: l.viewport,
        rowHeight: rowH,
        x,
        y: y + l.scrollTop,
      });
      if (hit.kind === 'key') refs = keyRefsAt(l.asset, hit.row, hit.key);
    }
    if (refs.length === 0) return false;
    const held = new Set(l.selection.keys.map(keyRefId));
    if (!refs.some((k) => held.has(keyRefId(k)))) select({ keys: refs, clips: [] });
    return true;
  };

  const clipHitAt: LaneEdit['clipHitAt'] = (e) => {
    const l = liveRef.current;
    if (!target || press.current || l.curves) return null;
    const rowH = rowHNow(l);
    if (rowH <= 0) return null;
    const r = e.currentTarget.getBoundingClientRect();
    const hit = hitTest({
      rows: l.rows,
      viewport: l.viewport,
      rowHeight: rowH,
      x: e.clientX - r.left,
      y: e.clientY - r.top + l.scrollTop,
    });
    if (hit.kind === 'clip-body' || hit.kind === 'clip-edge' || hit.kind === 'ease-handle')
      return {
        kind: 'clip',
        ref: { trackId: hit.clip.trackId, clipId: hit.clip.id },
        rowIndex: hit.row.index,
        start: hit.clip.start,
        duration: hit.clip.duration,
        zone: hit.kind === 'clip-edge' ? 'edge' : hit.kind === 'ease-handle' ? 'handle' : 'body',
      };
    if (hit.kind === 'empty' && hit.row?.hitClips) {
      const k = hit.row.row.kind;
      const trackId = hit.row.row.trackId;
      if (trackId !== null && k !== 'event' && k !== 'binding')
        return { kind: 'gap', trackId, tick: hit.tick };
    }
    return null;
  };

  const keyPointAt: LaneEdit['keyPointAt'] = (e) => {
    const l = liveRef.current;
    if (!target || press.current) return null;
    const r = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    if (l.curves) {
      const hit = hitCurves({
        asset: l.asset,
        curves: l.curves.visible,
        selection: l.selection.keys,
        scale: l.curves.scale,
        x,
        y,
        cycle: null,
      });
      const nearest =
        hit.kind === 'empty' && l.curves.visible.length > 1
          ? nearestCurveAt(l.asset, l.curves.visible, l.curves.scale, x, y)
          : null;
      return keyPointFromCurvesHit(
        hit,
        l.curves.visible,
        l.selection.keys,
        xToTick(l.curves.scale, x),
        nearest,
      );
    }
    const rowH = rowHNow(l);
    if (rowH <= 0) return null;
    const hit = hitTest({
      rows: l.rows,
      viewport: l.viewport,
      rowHeight: rowH,
      x,
      y: y + l.scrollTop,
    });
    return keyPointFromDopeHit(l.asset, hit);
  };

  const clipKeyPointAt: LaneEdit['clipKeyPointAt'] = (e) => {
    const l = liveRef.current;
    if (!target || press.current || l.curves) return null;
    const rowH = rowHNow(l);
    if (rowH <= 0) return null;
    const r = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - r.left;
    const hit = hitTest({
      rows: l.rows,
      viewport: l.viewport,
      rowHeight: rowH,
      x,
      y: e.clientY - r.top + l.scrollTop,
    });
    return keyPointFromClipHit(l.asset, hit, xToTick(l.viewport, x));
  };

  const addKeyPoint: LaneEdit['addKeyPoint'] = (point) => {
    const l = liveRef.current;
    if (!target) return;
    const tpf = assetTicksPerFrame(l.asset);
    if (tpf === undefined) return report('the timeline time model is invalid');
    const r = keyPointOps(l.asset, tpf, point);
    if (!r.ok) return report(r.message);
    const problem = target.apply(r.ops, 'Add key');
    report(problem);
    if (!problem) select({ keys: r.keys, clips: [] });
  };

  return {
    keyPointAt,
    clipKeyPointAt,
    addKeyPoint,
    marquee,
    invalid,
    dragging,
    lanes,
    ruler,
    curves,
    box,
    curveDrag,
    cancel,
    pickKeyAt,
    clipHitAt,
  };
}
