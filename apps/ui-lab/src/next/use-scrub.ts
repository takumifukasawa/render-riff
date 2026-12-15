/**
 * UL2a: the press / drag / click mechanics of NumberFieldNext, for the colour variants that drag a
 * channel (ColorDragNext, ColorStripsNext). A press that moves less than the kit's scrub threshold
 * is a click; once it moves, every move reports the sideways step since the last move and the
 * speed exponent from the vertical offset since the press (`speedExp`: same dead zone, decades and
 * Shift / Alt as NumberFieldNext). Escape (`cancel`) ends a drag and lets the owner restore.
 */
import { useRef, useState, type PointerEvent } from 'react';
import { SCRUB_THRESHOLD_PX } from '../kit';
import { speedExp } from './number-field-next-model';

export type ScrubPress = {
  x0: number;
  y0: number;
  rect: DOMRect;
};
export type ScrubMove = {
  /** sideways px since the last move */
  dx: number;
  /** log10 of the speed (0 = x1) */
  exp: number;
  press: ScrubPress;
  clientX: number;
};
/** The live feedback: speed and how far the pointer moved sideways. */
export type ScrubDrag = { exp: number; offset: number };

export type ScrubHandlers = {
  /** A press started (after focus / capture); false = ignore this press. */
  onPress?: (e: PointerEvent<HTMLElement>, press: ScrubPress) => boolean | void;
  /** The first move past the threshold (before its onMove). */
  onDragStart?: (press: ScrubPress, clientX: number) => void;
  onMove: (m: ScrubMove) => void;
  onClick?: (press: ScrubPress, e: PointerEvent<HTMLElement>) => void;
};

type Live = ScrubPress & { id: number; x: number; moved: boolean };

export function useScrub(h: ScrubHandlers, disabled?: boolean) {
  const live = useRef<Live | null>(null);
  const [drag, setDrag] = useState<ScrubDrag | null>(null);

  const end = (e: PointerEvent<HTMLElement>) => {
    const l = live.current;
    if (!l || l.id !== e.pointerId) return null;
    live.current = null;
    setDrag(null);
    return l;
  };

  const handlers = {
    onPointerDown(e: PointerEvent<HTMLElement>) {
      if (disabled || e.button !== 0) return;
      const el = e.currentTarget;
      const press: ScrubPress = { x0: e.clientX, y0: e.clientY, rect: el.getBoundingClientRect() };
      if (h.onPress?.(e, press) === false) return;
      el.focus();
      el.setPointerCapture?.(e.pointerId);
      live.current = { ...press, id: e.pointerId, x: e.clientX, moved: false };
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
      const exp = speedExp(e.clientY - l.y0, { shift: e.shiftKey, alt: e.altKey });
      h.onMove({ dx: e.clientX - l.x, exp, press: l, clientX: e.clientX });
      l.x = e.clientX;
      setDrag({ exp, offset: l.x - l.x0 });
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
    setDrag(null);
    return true;
  };

  return { handlers, drag, cancel };
}
