/**
 * UL2a variant A: swatch + hex field; the swatch opens a popover with a saturation / value plane,
 * a hue strip, an alpha strip (checkerboard) and recent colours. Everything changes the value
 * live. The popover is placed by `placePopover` (below, or above when it does not fit; always
 * inside the viewport) and closes on a press outside or Escape (Escape also restores the colour it
 * opened with). It is rendered inside the field (position: fixed), so the `.lab-next` look reaches
 * it. No words on screen: names are aria-label / title only.
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { HexInput, Swatch, swatchStyle, type ColorNextProps } from './color-parts';
import {
  formatHex,
  formatOpaqueHex,
  hsvaFromHex,
  placePopover,
  planeAt,
  pushRecent,
  stripAt,
  stripGradient,
  withChannel,
  type Channel,
  type Hsva,
} from './color-next-model';

const RECENT_LIMIT = 8;
/** A few colours so the recent row is not empty on first open (prototype only). */
const SEED_RECENT = ['#ff9a2e', '#0090ff', '#12a594', '#e5484d', '#ffffff', '#000000'];

export function ColorPopoverNext(p: ColorNextProps) {
  return (
    <PopoverRow {...p} name="open picker">
      {(q) => (
        <>
          <Plane {...q} />
          <PickStrip {...q} channel="h" />
          <PickStrip {...q} channel="a" />
          <RecentRow {...q} />
        </>
      )}
    </PopoverRow>
  );
}

/**
 * Swatch + hex row whose swatch opens a popover (A, D, E share it). `children` renders the
 * popover's content. The row never changes size; Escape restores the opening colour and returns
 * focus to the swatch; a press outside keeps the colour.
 */
export function PopoverRow(
  p: ColorNextProps & {
    name: string;
    children: (q: ColorNextProps & { recent: string[]; opened: Hsva }) => ReactNode;
  },
) {
  const [open, setOpen] = useState(false);
  const [recent, setRecent] = useState<string[]>(SEED_RECENT);
  const anchor = useRef<HTMLSpanElement>(null);
  const [opened, setOpened] = useState<Hsva>(p.value);

  const close = (restore: boolean) => {
    setOpen(false);
    if (restore) {
      p.onChange(opened);
      anchor.current?.querySelector<HTMLElement>('.lcn-swatch')?.focus();
    } else if (formatHex(p.value) !== formatHex(opened))
      setRecent((r) => pushRecent(r, formatHex(p.value), RECENT_LIMIT));
  };

  return (
    <span className="lcn-row" ref={anchor}>
      <Swatch
        value={p.value}
        label={`${p.label}: ${p.name}`}
        expanded={open}
        disabled={p.disabled}
        onClick={() => {
          if (open) return close(false);
          setOpened(p.value);
          setOpen(true);
        }}
      />
      <HexInput {...p} className="lcn-hex" />
      {open && (
        <PopoverShell {...p} anchor={anchor} onClose={close}>
          {p.children({ ...p, recent, opened })}
        </PopoverShell>
      )}
    </span>
  );
}

/** Recent colours row (A and D). */
export function RecentRow(p: ColorNextProps & { recent: string[] }) {
  const c = p.value;
  return (
    <div className="lcn-recent" role="group" aria-label={`${p.label}: recent colours`}>
      {p.recent.map((hex) => {
        const r = hsvaFromHex(hex, c)!;
        return (
          <button
            key={hex}
            type="button"
            className="lcn-chip"
            aria-label={hex}
            title={hex}
            aria-pressed={formatHex(c) === hex}
            style={swatchStyle(r)}
            onClick={() => p.onChange(r)}
          />
        );
      })}
    </div>
  );
}

/** The popover surface (placement, outside press, Escape) shared by A and D. */
export function PopoverShell(
  p: ColorNextProps & {
    anchor: RefObject<HTMLSpanElement | null>;
    onClose: (restore: boolean) => void;
    children: ReactNode;
  },
) {
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const onClose = useRef(p.onClose);
  useEffect(() => {
    onClose.current = p.onClose;
  });

  // place (and re-place on resize / scroll) inside the viewport
  useLayoutEffect(() => {
    const place = () => {
      const a = p.anchor.current?.getBoundingClientRect();
      const b = box.current;
      if (!a || !b) return;
      setPos(
        placePopover(
          { left: a.left, top: a.top, width: a.width, height: a.height },
          { width: b.offsetWidth, height: b.offsetHeight },
          { width: window.innerWidth, height: window.innerHeight },
        ),
      );
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [p.anchor]);

  // a press outside (not on the anchor row) closes and keeps the colour
  useEffect(() => {
    const down = (e: globalThis.PointerEvent) => {
      const t = e.target as Node;
      if (box.current?.contains(t) || p.anchor.current?.contains(t)) return;
      onClose.current(false);
    };
    document.addEventListener('pointerdown', down, true);
    return () => document.removeEventListener('pointerdown', down, true);
  }, [p.anchor]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      p.onClose(true);
    }
  };

  const style: CSSProperties = pos
    ? { left: pos.left, top: pos.top }
    : { left: 0, top: 0, visibility: 'hidden' };

  return (
    <div
      ref={box}
      className="lcn-popover"
      role="dialog"
      aria-label={p.label}
      style={style}
      onKeyDown={onKeyDown}
    >
      {p.children}
    </div>
  );
}

/** Pointer capture + absolute positioning for the plane and the strips. */
function usePick(set: (x: number, y: number, r: DOMRect) => void) {
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    e.currentTarget.focus();
    set(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect());
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!e.currentTarget.hasPointerCapture?.(e.pointerId)) return;
    set(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect());
  };
  return { onPointerDown, onPointerMove };
}

const KEY_STEP = 0.01;

function Plane(p: ColorNextProps) {
  const c = p.value;
  const pick = usePick((x, y, r) => p.onChange({ ...c, ...planeAt(x, y, r) }));
  const hue = formatOpaqueHex({ h: c.h, s: 1, v: 1, a: 1 });
  return (
    <div
      className="lcn-plane"
      role="slider"
      tabIndex={0}
      aria-label={`${p.label}: saturation and brightness`}
      title={`${p.label}: saturation and brightness`}
      aria-valuetext={`${Math.round(c.s * 100)}%, ${Math.round(c.v * 100)}%`}
      style={{ backgroundColor: hue }}
      {...pick}
      onKeyDown={(e) => {
        const d = (e.shiftKey ? 10 : 1) * KEY_STEP;
        const k: Record<string, Partial<Hsva>> = {
          ArrowLeft: { s: Math.max(0, c.s - d) },
          ArrowRight: { s: Math.min(1, c.s + d) },
          ArrowUp: { v: Math.min(1, c.v + d) },
          ArrowDown: { v: Math.max(0, c.v - d) },
        };
        if (!k[e.key]) return;
        e.preventDefault();
        p.onChange({ ...c, ...k[e.key] });
      }}
    >
      <i
        className="lcn-thumb"
        style={{
          left: `${c.s * 100}%`,
          top: `${(1 - c.v) * 100}%`,
          background: formatOpaqueHex(c),
        }}
      />
    </div>
  );
}

const STRIP_NAME: Partial<Record<Channel, string>> = { h: 'hue', a: 'opacity' };

export function PickStrip(p: ColorNextProps & { channel: 'h' | 'a' }) {
  const c = p.value;
  const ch = p.channel;
  const t = ch === 'h' ? c.h / 360 : c.a;
  const pick = usePick((x, _y, r) => p.onChange(withChannel(c, ch, stripAt(x, r))));
  const name = `${p.label}: ${STRIP_NAME[ch]}`;
  return (
    <div
      className="lcn-pick-strip"
      data-channel={ch}
      role="slider"
      tabIndex={0}
      aria-label={name}
      title={name}
      aria-valuemin={0}
      aria-valuemax={ch === 'h' ? 360 : 100}
      aria-valuenow={Math.round(ch === 'h' ? c.h : c.a * 100)}
      style={{
        backgroundImage: `${stripGradient(c, ch)}${ch === 'a' ? ', var(--lcn-checker)' : ''}`,
      }}
      {...pick}
      onKeyDown={(e) => {
        const d = (e.shiftKey ? 10 : 1) * KEY_STEP;
        const n = e.key === 'ArrowRight' ? d : e.key === 'ArrowLeft' ? -d : 0;
        if (!n) return;
        e.preventDefault();
        p.onChange(withChannel(c, ch, t + n));
      }}
    >
      <i className="lcn-strip-thumb" style={{ left: `${t * 100}%` }} />
    </div>
  );
}
