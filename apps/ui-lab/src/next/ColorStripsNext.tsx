/**
 * UL2a variant C: inline strips. The row is swatch + hex field + a chevron; the swatch (or the
 * chevron) opens four strips under the row inside the panel: hue, saturation, brightness and
 * opacity, each drawn as its gradient at the current colour (opacity over a checkerboard) with a
 * value line. A strip drags like a ranged NumberFieldNext bar: a press away from the line jumps
 * there, a press on the line nudges from the value; the pointer's height sets the speed (same
 * continuous rule and ticks); a click without moving jumps to the point. Hue wraps around.
 * UL2a5: Shift x10 / Alt x0.1 / Q snap while dragging (read mid-drag); ← → step 0.01, Shift = the
 * snap interval, Alt = 0.001.
 */
import { useRef, useState } from 'react';
import { DragTicks, HexInput, Swatch, type ColorNextProps } from './color-parts';
import {
  CHANNEL_NAMES,
  CHANNELS,
  channelDrag,
  channelKeyStep,
  channelValue,
  nudgeChannel,
  snapChannels,
  stripAt,
  stripGradient,
  withChannel,
  type Channel,
  type Hsva,
} from './color-next-model';
import { LINE_GRAB_PX } from './number-field-next-model';
import { focusStepSize } from './tweak-keys';
import { useScrub } from './use-scrub';
import { rowStateAttrs } from './field-state';

export function ColorStripsNext(p: ColorNextProps & { defaultOpen?: boolean }) {
  const [open, setOpen] = useState(p.defaultOpen ?? false);
  const toggle = () => setOpen((o) => !o);
  const name = open ? `${p.label}: close strips` : `${p.label}: open strips`;
  return (
    <span className="lcs lfs-row" data-open={open || undefined} {...rowStateAttrs(p)}>
      <span className="lcn-row">
        <Swatch
          value={p.value}
          label={name}
          expanded={open}
          disabled={p.disabled}
          onClick={toggle}
        />
        <HexInput {...p} className="lcn-hex lcn-grow" />
        <button
          type="button"
          className="lcs-chevron"
          aria-label={name}
          title={name}
          aria-expanded={open}
          disabled={p.disabled}
          onClick={toggle}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>
      </span>
      {open && (
        <span className="lcs-strips" role="group" aria-label={p.label}>
          {CHANNELS.map((ch) => (
            <ChannelStrip key={ch} {...p} channel={ch} />
          ))}
        </span>
      )}
    </span>
  );
}

export function ChannelStrip(p: ColorNextProps & { channel: Channel }) {
  const ch = p.channel;
  /** the colour during a drag (set at the press; the moves accumulate on it) */
  const value = useRef(p.value);
  const start = useRef<Hsva>(p.value);
  /** the press was away from the value line: the drag starts at the pointer */
  const jump = useRef(false);
  const t = channelValue(p.value, ch);

  /** keep the unsnapped colour (the drag accumulates on it); emit it snapped while Q is held */
  const set = (c: Hsva, snap = false) => {
    value.current = c;
    p.onChange(snap ? snapChannels(c, [ch]) : c);
  };
  const scrub = useScrub(
    {
      onPress(_e, press) {
        start.current = p.value;
        value.current = p.value;
        const lineX = press.rect.left + t * press.rect.width;
        jump.current = Math.abs(press.x0 - lineX) > LINE_GRAB_PX;
      },
      onDragStart(press, clientX) {
        if (jump.current) set(withChannel(value.current, ch, stripAt(clientX, press.rect)));
      },
      onMove({ dx, exp, snap, press }) {
        set(channelDrag(value.current, ch, dx, exp, press.rect.width), snap);
      },
      onKeys({ snap }) {
        set(value.current, snap);
      },
      onClick(press) {
        set(withChannel(value.current, ch, stripAt(press.x0, press.rect)));
      },
    },
    { disabled: p.disabled },
  );
  const name = `${p.label} ${CHANNEL_NAMES[ch]}`;
  return (
    <span
      className="lcs-strip"
      data-channel={ch}
      role="slider"
      tabIndex={p.disabled ? -1 : 0}
      aria-label={name}
      title={`${name}: drag, or click to set`}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(t * 100)}
      aria-disabled={p.disabled || undefined}
      data-dragging={scrub.drag ? true : undefined}
      style={{
        backgroundImage: `${stripGradient(p.value, ch)}${ch === 'a' ? ', var(--lcn-checker)' : ''}`,
      }}
      {...scrub.handlers}
      onKeyDown={(e) => {
        if (p.disabled) return;
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          const d = (e.key === 'ArrowRight' ? 1 : -1) * channelKeyStep(ch, focusStepSize(e));
          p.onChange(nudgeChannel(p.value, ch, d));
        } else if (e.key === 'Escape' && scrub.cancel()) {
          p.onChange(start.current);
        }
      }}
    >
      <i className="lcs-line" style={{ left: `${t * 100}%` }} />
      {scrub.drag && <DragTicks drag={scrub.drag} />}
    </span>
  );
}
