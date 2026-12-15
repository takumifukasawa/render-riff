/**
 * UL2a2 variant D: the strips of variant C (ChannelStrip, reused) in variant A's popover
 * (PopoverRow, reused). The row stays one line; the swatch opens the popover with the hue,
 * saturation, brightness and opacity strips and the recent colours. No layout shift.
 */
import { CHANNELS } from './color-next-model';
import { ChannelStrip } from './ColorStripsNext';
import { PopoverRow, RecentRow } from './ColorPopoverNext';
import type { ColorNextProps } from './color-parts';

export function ColorStripsPopoverNext(p: ColorNextProps) {
  return (
    <PopoverRow {...p} name="open strips">
      {(q) => (
        <>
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
