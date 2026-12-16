/**
 * UL2a: the press / drag / click mechanics of NumberFieldNext, for the colour variants that drag a
 * channel (ColorDragNext, ColorStripsNext). A press that moves less than the kit's scrub threshold
 * is a click; once it moves, every move reports the sideways step since the last move and the
 * speed exponent from the vertical offset since the press (`speedExp`: same dead zone, decades and
 * Shift / Alt as NumberFieldNext). Escape (`cancel`) ends a drag and lets the owner restore.
 * UL2a5: the keys are read mid-drag (useDragKeys, on window during the drag only): Shift x10 and
 * Alt x0.1 fix the speed exponent (UL2a6: the vertical offset is ignored while held, and its release
 * re-bases the vertical origin to the pointer; unless `scaleKeys: false`), Q sets `snap`.
 */
import { useRef, useState, type PointerEvent } from 'react';
import { SCRUB_THRESHOLD_PX } from '../kit';
import { newSpeedState, speedAt, type SpeedState } from './number-field-next-model';
import { dragScale, type HeldKeys } from './tweak-keys';
import { useDragKeys } from './use-drag-keys';

export type ScrubPress = {
  x0: number;
  y0: number;
  rect: DOMRect;
};
export type ScrubMove = {
  /** sideways px since the last move */
  dx: number;
  /** log10 of the speed (0 = x1; vertical speed plus the Shift / Alt keys) */
  exp: number;
  /** Q held: the owner snaps what it emits */
  snap: boolean;
  /** all keys held now */
  held: HeldKeys;
  press: ScrubPress;
  clientX: number;
};
/** The live feedback: speed, the key part of it, Q, and how far the pointer moved sideways. */
export type ScrubDrag = {
  exp: number;
  keyExp: number;
  snap: boolean;
  offset: number;
  /** Ctrl held: the vertical speed is frozen (UL2d3) */
  frozen: boolean;
};

export type ScrubHandlers = {
  /** A press started (after focus / capture); false = ignore this press. */
  onPress?: (e: PointerEvent<HTMLElement>, press: ScrubPress) => boolean | void;
  /** The first move past the threshold (before its onMove). */
  onDragStart?: (press: ScrubPress, clientX: number) => void;
  onMove: (m: ScrubMove) => void;
  onClick?: (press: ScrubPress, e: PointerEvent<HTMLElement>) => void;
  /** The held keys changed during a drag (no pointer move): `snap` / `held` as in onMove. */
  onKeys?: (k: { snap: boolean; held: HeldKeys }) => void;
};

export type ScrubOptions = {
  disabled?: boolean;
  /** Shift / Alt scale the speed (default true; variant B uses them to pick a channel). */
  scaleKeys?: boolean;
};

type Live = ScrubPress & {
  id: number;
  x: number;
  y: number;
  speed: SpeedState;
  moved: boolean;
};

export function useScrub(h: ScrubHandlers, opts: ScrubOptions = {}) {
  const live = useRef<Live | null>(null);
  const [drag, setDrag] = useState<ScrubDrag | null>(null);
  const scaleOpts = { scaleKeys: opts.scaleKeys ?? true };
  const feedback = (l: Live, held: HeldKeys) => {
    const k = dragScale(held, scaleOpts);
    // a scale key fixes the speed (the vertical offset is ignored); its release re-bases the origin;
    // Ctrl freezes the vertical speed (model speedAt)
    const sp = speedAt(l.speed, l.y, k.exp, held.includes('control'));
    l.speed = sp.st;
    return {
      exp: sp.exp,
      keyExp: k.exp,
      snap: k.snap,
      offset: l.x - l.x0,
      frozen: sp.frozen,
    };
  };
  const keys = useDragKeys((held) => {
    const l = live.current;
    if (!l?.moved) return;
    const f = feedback(l, held);
    setDrag(f);
    h.onKeys?.({ snap: f.snap, held });
  });

  const end = (e: PointerEvent<HTMLElement>) => {
    const l = live.current;
    if (!l || l.id !== e.pointerId) return null;
    live.current = null;
    keys.end();
    setDrag(null);
    return l;
  };

  const handlers = {
    onPointerDown(e: PointerEvent<HTMLElement>) {
      if (opts.disabled || e.button !== 0) return;
      const el = e.currentTarget;
      const press: ScrubPress = { x0: e.clientX, y0: e.clientY, rect: el.getBoundingClientRect() };
      if (h.onPress?.(e, press) === false) return;
      el.focus();
      el.setPointerCapture?.(e.pointerId);
      live.current = {
        ...press,
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        speed: newSpeedState(e.clientY),
        moved: false,
      };
      keys.begin(e);
    },
    onPointerMove(e: PointerEvent<HTMLElement>) {
      const l = live.current;
      if (!l || l.id !== e.pointerId) return;
      if (!l.moved) {
        if (Math.abs(e.clientX - l.x0) < SCRUB_THRESHOLD_PX) return;
        l.moved = true;
        h.onDragStart?.(l, e.clientX);
        l.x = e.clientX;
      }
      l.y = e.clientY;
      const held = keys.current();
      const f = feedback(l, held);
      h.onMove({
        dx: e.clientX - l.x,
        exp: f.exp,
        snap: f.snap,
        held,
        press: l,
        clientX: e.clientX,
      });
      l.x = e.clientX;
      setDrag(f);
    },
    onPointerUp(e: PointerEvent<HTMLElement>) {
      const l = end(e);
      if (l && !l.moved) h.onClick?.(l, e);
    },
    onPointerCancel: end,
    onLostPointerCapture: end,
  };

  /** Escape: end a drag in progress; true when there was one (the owner restores its value). */
  const cancel = () => {
    if (!live.current?.moved) return false;
    live.current = null;
    keys.end();
    setDrag(null);
    return true;
  };

  return { handlers, drag, cancel, held: keys.held };
}
