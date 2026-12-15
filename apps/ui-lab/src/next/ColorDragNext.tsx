/**
 * UL2a variant B (Tweeq InputColor style): drag in the field to tweak one channel relatively.
 * - The field is swatch + hex text + a channel indicator at the right end: four tiny gradient
 *   strips stacked top to bottom (hue, saturation, brightness, opacity). The active one is bright
 *   with a marker at its value, the others dim. Pressing on the indicator picks the strip under the
 *   pointer (the band of its height, `channelAtY`); hovering it previews which one.
 * - A sideways drag anywhere in the field changes the active channel: the whole channel over the
 *   field's width at x1, faster / slower with the pointer's height (NumberFieldNext's continuous
 *   speed rule; the same ticks along the bottom edge). Hue wraps around.
 * - A click without moving (not on the indicator) types a hex; Enter / Escape.
 * - Shortcuts only: Shift x10 / Alt x0.1 while dragging, ← → nudge, ↑ ↓ pick the channel, Escape
 *   cancels a drag.
 */
import { useRef, useState, type PointerEvent } from 'react';
import { DragTicks, HexInput, Swatch, type ColorNextProps } from './color-parts';
import {
  CHANNEL_NAMES,
  CHANNELS,
  channelAtY,
  channelDrag,
  channelValue,
  nudgeChannel,
  formatHex,
  stripGradient,
  type Channel,
  type Hsva,
} from './color-next-model';
import { useScrub } from './use-scrub';

export function ColorDragNext(p: ColorNextProps) {
  const [active, setActive] = useState<Channel>('h');
  const [hover, setHover] = useState<Channel | null>(null);
  const [typing, setTyping] = useState(false);
  const indicator = useRef<HTMLSpanElement>(null);
  const start = useRef<Hsva>(p.value);
  /** the colour during a drag (set at the press; the moves accumulate on it) */
  const value = useRef(p.value);

  /** the channel band under the pointer when it is over the indicator, else null */
  const bandAt = (e: PointerEvent<HTMLElement>): Channel | null => {
    const r = indicator.current?.getBoundingClientRect();
    if (!r || e.clientX < r.left - 2 || e.clientX > r.right + 2) return null;
    return channelAtY(e.clientY - r.top, r.height);
  };

  const scrub = useScrub(
    {
      onPress(e) {
        start.current = p.value;
        value.current = p.value;
        const band = bandAt(e);
        if (band) setActive(band);
      },
      onMove({ dx, exp, press }) {
        const next = channelDrag(value.current, active, dx, exp, press.rect.width);
        value.current = next;
        p.onChange(next);
      },
      onClick(_press, e) {
        if (!bandAt(e)) setTyping(true);
      },
    },
    p.disabled,
  );

  if (typing)
    return (
      <span className="lcn-row">
        <Swatch value={p.value} label={p.label} />
        <HexInput {...p} className="lcn-hex lcn-grow" autoFocus onDone={() => setTyping(false)} />
      </span>
    );

  const shownChannel = hover ?? active;
  const name = `${p.label}: drag to change ${CHANNEL_NAMES[active].toLowerCase()}, click to type`;
  return (
    <span
      className="lcd"
      role="slider"
      tabIndex={p.disabled ? -1 : 0}
      aria-label={`${p.label} ${CHANNEL_NAMES[active]}`}
      aria-valuetext={formatHex(p.value)}
      aria-valuenow={Math.round(channelValue(p.value, active) * 100)}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-disabled={p.disabled || undefined}
      title={name}
      data-dragging={scrub.drag ? true : undefined}
      {...scrub.handlers}
      onPointerMove={(e) => {
        scrub.handlers.onPointerMove(e);
        if (!scrub.drag) setHover(bandAt(e));
      }}
      onPointerLeave={() => setHover(null)}
      onKeyDown={(e) => {
        if (p.disabled) return;
        const i = CHANNELS.indexOf(active);
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          const j = (i + (e.key === 'ArrowDown' ? 1 : CHANNELS.length - 1)) % CHANNELS.length;
          setActive(CHANNELS[j]!);
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          const d = (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 0.1 : 0.01);
          p.onChange(nudgeChannel(p.value, active, d));
        } else if (e.key === 'Enter') {
          e.preventDefault();
          setTyping(true);
        } else if (e.key === 'Escape' && scrub.cancel()) {
          p.onChange(start.current);
        }
      }}
    >
      <Swatch value={p.value} label={p.label} />
      <span className="lcd-text">{formatHex(p.value)}</span>
      <span className="lcd-channels" ref={indicator} aria-hidden="true">
        {CHANNELS.map((ch) => (
          <span
            key={ch}
            className="lcd-band"
            data-active={ch === shownChannel || undefined}
            title={CHANNEL_NAMES[ch]}
          >
            <span
              className="lcd-strip"
              data-channel={ch}
              style={{
                backgroundImage: `${stripGradient(p.value, ch)}${ch === 'a' ? ', var(--lcn-checker-fine)' : ''}`,
              }}
            />
            {ch === shownChannel && (
              <i className="lcd-mark" style={{ left: `${channelValue(p.value, ch) * 100}%` }} />
            )}
          </span>
        ))}
      </span>
      {scrub.drag && <DragTicks drag={scrub.drag} />}
    </span>
  );
}
