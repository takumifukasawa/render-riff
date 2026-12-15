/**
 * UL2a: the kinds of value in the Inputs lab and their variants. UL2b..d add choices, vector /
 * angle and on-off / time here as more `defineKind(...)` entries.
 */
import { formatHex, hsvaFromHex, type Hsva } from '../next/color-next-model';
import { ColorDiscNext } from '../next/ColorDiscNext';
import { ColorDragNext } from '../next/ColorDragNext';
import { ColorPopoverNext } from '../next/ColorPopoverNext';
import { ColorStripsNext } from '../next/ColorStripsNext';
import { ColorStripsPopoverNext } from '../next/ColorStripsPopoverNext';
import { ColorWheelNext } from '../next/ColorWheelNext';
import type { AnyInputKind } from './input-kinds';
import { defineKind } from './VariantBoard';

const pct = (x: number) => `${Math.round(x * 100)}`;

export const COLOR_KIND = defineKind<Hsva>({
  id: 'color',
  title: 'Colour',
  label: 'Base colour',
  initial: { ...hsvaFromHex('#ff9a2e')!, a: 0.85 },
  readout: (c) =>
    `${formatHex(c)}  h ${Math.round(c.h)}  s ${pct(c.s)}  v ${pct(c.v)}  a ${pct(c.a)}`,
  variants: [
    {
      id: 'A',
      name: 'Popover picker',
      note: 'Swatch opens plane + hue + opacity + recent. Type in the hex field.',
      Component: ColorPopoverNext,
    },
    {
      id: 'B',
      name: 'Drag in the field',
      note: 'Drag sideways = the bright strip at the right; press a strip to pick it. Up / down = speed. Click = type.',
      Component: ColorDragNext,
    },
    {
      id: 'C',
      name: 'Inline strips',
      note: 'Swatch or chevron opens the strips under the row. Drag a strip like a bar; click to set.',
      Component: (p) => <ColorStripsNext {...p} defaultOpen={!p.inRow} />,
    },
    {
      id: 'D',
      name: 'Strips in a popover',
      note: "Swatch opens C's strips + recent colours in A's popover; the row stays one line.",
      Component: ColorStripsPopoverNext,
    },
    {
      id: 'E',
      name: 'Hue wheel',
      note: 'Swatch opens a hue ring around a saturation / brightness square, an opacity strip and recent colours.',
      Component: ColorWheelNext,
    },
    {
      id: 'F',
      name: 'Hue disc',
      note: 'Swatch opens one filled disc (angle = hue, centre to edge = saturation), a brightness strip, an opacity strip and recent colours.',
      Component: ColorDiscNext,
    },
  ],
});

export const INPUT_KINDS: readonly AnyInputKind[] = [COLOR_KIND];
