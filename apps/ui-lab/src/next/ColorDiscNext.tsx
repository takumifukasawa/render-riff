/**
 * UL2a3 variant F: a hue disc in variant A's popover. One filled disc: angle = hue, distance from
 * the centre = saturation (white at the centre, fully saturated at the edge), drawn at the current
 * brightness; one handle, and a drag outside the disc clamps to its edge. Below: the brightness
 * strip (variant C's ChannelStrip, same drag rule), the opacity strip (A's, checkerboard) and the
 * recent colours.
 */
import type { KeyboardEvent, PointerEvent } from 'react';
import { PickStrip, PopoverRow, RecentRow } from './ColorPopoverNext';
import type { ColorNextProps } from './color-parts';
import { ChannelStrip } from './ColorStripsNext';
import { discAt, discPoint, formatOpaqueHex } from './color-next-model';

export function ColorDiscNext(p: ColorNextProps) {
  return (
    <PopoverRow {...p} name="open disc">
      {(q) => (
        <>
          <Disc {...q} />
          <span className="lcs-strips" role="group" aria-label={q.label}>
            <ChannelStrip {...q} channel="v" />
          </span>
          <PickStrip {...q} channel="a" />
          <RecentRow {...q} />
        </>
      )}
    </PopoverRow>
  );
}

const KEY_STEP = 0.01;

function Disc(p: ColorNextProps) {
  const c = p.value;
  const apply = (e: PointerEvent<HTMLDivElement>) => {
    p.onChange({
      ...c,
      ...discAt(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect(), c.h),
    });
  };
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || p.disabled) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    e.currentTarget.focus();
    apply(e);
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) apply(e);
  };
  const keys = (e: KeyboardEvent) => {
    const d = (e.shiftKey ? 10 : 1) * KEY_STEP;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const n = (e.key === 'ArrowRight' ? d : -d) * 360;
      p.onChange({ ...c, h: (((c.h + n) % 360) + 360) % 360 });
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      p.onChange({ ...c, s: Math.min(1, Math.max(0, c.s + (e.key === 'ArrowUp' ? d : -d))) });
    }
  };
  const pt = discPoint(c.h, c.s);
  const dim = 1 - c.v;
  return (
    <div
      className="lcw lcw-disc"
      role="slider"
      tabIndex={p.disabled ? -1 : 0}
      aria-label={`${p.label}: hue and saturation`}
      title={`${p.label}: hue and saturation`}
      aria-valuetext={`${Math.round(c.h)} degrees, ${Math.round(c.s * 100)}%`}
      style={{
        backgroundImage: `linear-gradient(rgb(0 0 0 / ${dim}), rgb(0 0 0 / ${dim})), radial-gradient(circle closest-side, #fff, transparent), conic-gradient(from 0deg, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)`,
      }}
      onPointerDown={down}
      onPointerMove={move}
      onKeyDown={keys}
    >
      <i
        className="lcn-thumb"
        style={{
          left: `${pt.x * 100}%`,
          top: `${pt.y * 100}%`,
          background: formatOpaqueHex(c),
        }}
      />
    </div>
  );
}
