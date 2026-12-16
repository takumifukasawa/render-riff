/**
 * UL2a2 variant E: a hue wheel in variant A's popover. A hue ring (drag around it = hue) surrounds
 * a saturation / value square (the inner shape: a square keeps the same x = saturation, y = value
 * mapping as variant A's plane, clamps trivially at its edges and fits the ring with the most
 * area; a triangle wastes a third of the area and needs barycentric clamping, a disc needs a
 * separate value strip). Below: the opacity strip (A's, checkerboard) and the recent colours.
 * A press starts on the ring or the square and the drag stays on that part.
 */
import { useRef, type KeyboardEvent } from 'react';
import { usePickDrag } from '@render-riff/riff-ui';
import { PickStrip, PopoverRow, RecentRow } from './ColorPopoverNext';
import { SnapGlyph, type ColorNextProps } from './color-parts';
import {
  formatOpaqueHex,
  snapChannels,
  wheelHueAt,
  wheelHuePoint,
  wheelSquareAt,
  wheelSquarePoint,
  wheelZoneAt,
  type WheelZone,
} from './color-next-model';

export function ColorWheelNext(p: ColorNextProps) {
  return (
    <PopoverRow {...p} name="open wheel">
      {(q) => (
        <>
          <Wheel {...q} />
          <PickStrip {...q} channel="a" />
          <RecentRow {...q} />
        </>
      )}
    </PopoverRow>
  );
}

const KEY_STEP = 0.01;
const pct = (t: number) => `${t * 100}%`;

function Wheel(p: ColorNextProps) {
  const c = p.value;
  const zone = useRef<WheelZone | null>(null);
  const ring = useRef<HTMLDivElement>(null);
  const square = useRef<HTMLDivElement>(null);

  // Shift / Alt: the handle follows a virtual pointer (finer / coarser); Q snaps (UL2a5)
  const pick = usePickDrag(
    (x, y, r, snap) => {
      if (zone.current === 'ring') {
        const n = { ...c, h: wheelHueAt(x, y, r) };
        p.onChange(snap ? snapChannels(n, ['h']) : n);
      } else if (zone.current === 'square') {
        const n = { ...c, ...wheelSquareAt(x, y, r) };
        p.onChange(snap ? snapChannels(n, ['s', 'v']) : n);
      }
    },
    {
      disabled: p.disabled,
      onPress(e, r) {
        zone.current = wheelZoneAt(e.clientX, e.clientY, r);
        if (!zone.current) return false;
        (zone.current === 'ring' ? ring : square).current?.focus();
        return true;
      },
    },
  );

  const hp = wheelHuePoint(c.h);
  const sp = wheelSquarePoint(c.s, c.v);
  const hueKeys = (e: KeyboardEvent) => {
    const d = (e.shiftKey ? 10 : 1) * KEY_STEP * 360;
    const n =
      e.key === 'ArrowRight' || e.key === 'ArrowUp'
        ? d
        : e.key === 'ArrowLeft' || e.key === 'ArrowDown'
          ? -d
          : 0;
    if (!n) return;
    e.preventDefault();
    p.onChange({ ...c, h: (((c.h + n) % 360) + 360) % 360 });
  };
  const svKeys = (e: KeyboardEvent) => {
    const d = (e.shiftKey ? 10 : 1) * KEY_STEP;
    const k: Record<string, Partial<typeof c>> = {
      ArrowLeft: { s: Math.max(0, c.s - d) },
      ArrowRight: { s: Math.min(1, c.s + d) },
      ArrowUp: { v: Math.min(1, c.v + d) },
      ArrowDown: { v: Math.max(0, c.v - d) },
    };
    if (!k[e.key]) return;
    e.preventDefault();
    p.onChange({ ...c, ...k[e.key] });
  };

  return (
    <div className="lcw" {...pick.handlers}>
      <div
        ref={ring}
        className="lcw-ring"
        role="slider"
        tabIndex={p.disabled ? -1 : 0}
        aria-label={`${p.label}: hue`}
        title={`${p.label}: hue`}
        aria-valuemin={0}
        aria-valuemax={360}
        aria-valuenow={Math.round(c.h)}
        onKeyDown={hueKeys}
      />
      <i
        className="lcn-thumb"
        style={{
          left: pct(hp.x),
          top: pct(hp.y),
          background: formatOpaqueHex({ h: c.h, s: 1, v: 1, a: 1 }),
        }}
      />
      <div
        ref={square}
        className="lcw-square"
        role="slider"
        tabIndex={p.disabled ? -1 : 0}
        aria-label={`${p.label}: saturation and brightness`}
        title={`${p.label}: saturation and brightness`}
        aria-valuetext={`${Math.round(c.s * 100)}%, ${Math.round(c.v * 100)}%`}
        style={{ backgroundColor: formatOpaqueHex({ h: c.h, s: 1, v: 1, a: 1 }) }}
        onKeyDown={svKeys}
      />
      <i
        className="lcn-thumb"
        style={{ left: pct(sp.x), top: pct(sp.y), background: formatOpaqueHex(c) }}
      />
      {pick.snap && <SnapGlyph />}
    </div>
  );
}
