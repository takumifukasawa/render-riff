/**
 * UL2a2 variant D: the strips of variant C (ChannelStrip, reused) in variant A's popover
 * (PopoverRow, reused). The row stays one line; the swatch opens the popover with the hue,
 * saturation, brightness and opacity strips and the recent colours. No layout shift.
 */
import { CHANNELS } from './color-next-model';
import { ChannelStrip } from './ColorStripsNext';
import { PopoverRow, RecentRow } from './ColorPopoverNext';
import { formatHex, formatOpaqueHex, type Hsva } from './color-next-model';
import type { ColorNextProps } from './color-parts';

/** Wide band: left = colour at open (click reverts), right = current colour, thin opaque bar below. */
function PreviewBand(p: ColorNextProps & { opened: Hsva }) {
  const cell = (c: Hsva) => ({
    backgroundImage: `linear-gradient(${formatHex(c)}, ${formatHex(c)}), var(--lcn-checker)`,
  });
  const bar = (c: Hsva) => ({ background: formatOpaqueHex(c) });
  return (
    <div className="lcs-band">
      <button
        type="button"
        className="lcs-band-old"
        aria-label={`${p.label}: ${formatHex(p.opened)}`}
        title={`${p.label}: ${formatHex(p.opened)}`}
        style={cell(p.opened)}
        onClick={() => p.onChange(p.opened)}
      >
        <i style={bar(p.opened)} />
      </button>
      <div
        className="lcs-band-new"
        role="img"
        aria-label={`${p.label}: ${formatHex(p.value)}`}
        style={cell(p.value)}
      >
        <i style={bar(p.value)} />
      </div>
    </div>
  );
}

export function ColorStripsPopoverNext(p: ColorNextProps) {
  return (
    <PopoverRow {...p} name="open strips">
      {(q) => (
        <>
          <PreviewBand {...q} />
          <span className="lcs-strips" role="group" aria-label={q.label}>
            {CHANNELS.map((ch) => (
              <ChannelStrip key={ch} {...q} channel={ch} />
            ))}
          </span>
          <RecentRow {...q} />
        </>
      )}
    </PopoverRow>
  );
}
