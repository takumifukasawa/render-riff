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
 * - Shortcuts only (UL2a5, Tweeq InputColor): while dragging, Shift or H = hue, S = saturation,
 *   V = value, Alt or A = alpha, R / G / B = red / green / blue (the last held key wins; the
 *   indicator switches to R G B A bands for an RGB key and follows the key, and falls back to the
 *   pointer's channel on keyup); Q snaps the channel. Shift / Alt pick channels here, so they do
 *   not scale the speed (the vertical speed still does). ← → nudge (Shift = snap interval, Alt =
 *   fine), ↑ ↓ pick the channel (H S V A R G B), Escape cancels a drag.
 */
import { useRef, useState, type PointerEvent } from 'react';
import { DragTicks, HexInput, Swatch, type ColorNextProps } from './color-parts';
import {
  CHANNEL_NAMES,
  CHANNELS,
  channelAtY,
  channelDrag,
  channelKeyStep,
  channelSetOf,
  channelValue,
  nudgeChannel,
  formatHex,
  snapChannels,
  stripGradient,
  type Channel,
  type ChannelSet,
  type Hsva,
} from './color-next-model';
import { focusStepSize, heldColorChannel, type HeldKeys } from './tweak-keys';
import { useScrub } from './use-scrub';
import { fieldStateAttrs, InvalidGlyph, rowStateAttrs } from './field-state';

/** ↑ ↓ cycle: the HSVA bands, then R G B (shown as R G B A). */
const KEY_CYCLE: ChannelSet = [...CHANNELS, 'r', 'g', 'b'];

export function ColorDragNext(p: ColorNextProps) {
  const [active, setActive] = useState<Channel>('h');
  const [hover, setHover] = useState<Channel | null>(null);
  const [typing, setTyping] = useState(false);
  const indicator = useRef<HTMLSpanElement>(null);
  const start = useRef<Hsva>(p.value);
  /** the colour during a drag (set at the press; the moves accumulate on it) */
  const value = useRef(p.value);

  /** the channel band under the pointer when it is over the indicator, else null */
  /** the bands shown when no key overrides: the set of the pointer / keyboard channel */
  const [bands, setBands] = useState<ChannelSet>(CHANNELS);
  const pick = (ch: Channel) => {
    setActive(ch);
    setBands((b) => channelSetOf(ch, b));
  };
  /** the channel a drag changes now: the held channel key, else the picked one */
  const dragChannel = (held: HeldKeys) => heldColorChannel(held) ?? active;
  const emit = (c: Hsva, held: HeldKeys, snap: boolean) => {
    value.current = c;
    p.onChange(snap ? snapChannels(c, [dragChannel(held)]) : c);
  };

  const bandAt = (e: PointerEvent<HTMLElement>, set: ChannelSet = bands): Channel | null => {
    const r = indicator.current?.getBoundingClientRect();
    if (!r || e.clientX < r.left - 2 || e.clientX > r.right + 2) return null;
    return channelAtY(e.clientY - r.top, r.height, set);
  };

  const scrub = useScrub(
    {
      onPress(e) {
        start.current = p.value;
        value.current = p.value;
        const band = bandAt(e);
        if (band) pick(band);
      },
      onMove({ dx, exp, snap, held, press }) {
        emit(channelDrag(value.current, dragChannel(held), dx, exp, press.rect.width), held, snap);
      },
      onKeys({ snap, held }) {
        emit(value.current, held, snap);
      },
      onClick(_press, e) {
        if (!bandAt(e)) setTyping(true);
      },
    },
    { disabled: p.disabled, scaleKeys: false },
  );

  if (typing)
    return (
      <span className="lcn-row lfs-row" {...rowStateAttrs(p)}>
        <Swatch value={p.value} label={p.label} />
        <HexInput {...p} className="lcn-hex lcn-grow" autoFocus onDone={() => setTyping(false)} />
      </span>
    );

  const keyChannel = scrub.drag ? heldColorChannel(scrub.held) : null;
  const shownBands = keyChannel ? channelSetOf(keyChannel, bands) : bands;
  const shownChannel = keyChannel ?? hover ?? active;
  const name = `${p.label}: drag to change ${CHANNEL_NAMES[active].toLowerCase()}, click to type (while dragging: Shift / H, S, V, Alt / A, R, G, B pick the channel; Q snaps)`;
  return (
    <span
      className="lcd lfs"
      {...fieldStateAttrs(p)}
      role="slider"
      tabIndex={p.disabled ? -1 : 0}
      aria-label={`${p.label} ${CHANNEL_NAMES[active]}`}
      aria-valuetext={formatHex(p.value)}
      aria-valuenow={Math.round(channelValue(p.value, active) * 100)}
      aria-valuemin={0}
      aria-valuemax={100}
      title={name}
      data-dragging={scrub.drag ? true : undefined}
      data-key-channel={keyChannel ?? undefined}
      {...scrub.handlers}
      onPointerMove={(e) => {
        scrub.handlers.onPointerMove(e);
        if (!scrub.drag) setHover(bandAt(e));
      }}
      onPointerLeave={() => setHover(null)}
      onKeyDown={(e) => {
        if (p.disabled) return;
        const n = KEY_CYCLE.length;
        const i = KEY_CYCLE.indexOf(active);
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          pick(KEY_CYCLE[(i + (e.key === 'ArrowDown' ? 1 : n - 1)) % n]!);
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          const d = (e.key === 'ArrowRight' ? 1 : -1) * channelKeyStep(active, focusStepSize(e));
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
      {p.invalid && !p.disabled && <InvalidGlyph />}
      <span className="lcd-channels" ref={indicator} aria-hidden="true">
        {shownBands.map((ch) => (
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
