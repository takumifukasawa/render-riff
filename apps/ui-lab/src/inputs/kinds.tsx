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
import { CheckboxNext, FlatToggleNext, SwitchNext, ToggleStrokeNext } from '../next/ToggleNext';
import { FramesNext, TimecodeNext } from '../next/TimeNext';
import { formatTimecode, type TimeValue } from '../next/time-next-model';
import type { AnyInputKind } from './input-kinds';
import { KNOB_KIND } from './knob-kind';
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

/** UL2d: On / Off (Tweeq InputSwitch / InputCheckbox gestures) and a multi-row stroke column. */
export const TOGGLE_KIND = defineKind<boolean>({
  id: 'toggle',
  title: 'On / Off',
  label: 'Visible',
  initial: true,
  readout: (v) => (v ? 'on' : 'off'),
  variants: [
    {
      id: 'A',
      name: 'Switch',
      note: 'Click toggles. Drag right = on, left = off (the knob follows). Keys T Y 1 P on, F N 0 M off.',
      Component: SwitchNext,
    },
    {
      id: 'B',
      name: 'Checkbox',
      note: 'Same as A: click, or swipe right / left; the same keys.',
      Component: CheckboxNext,
    },
    {
      id: 'C',
      name: 'Flat button',
      note: 'Ableton-like square, accent fill when on. Click toggles; the same keys.',
      Component: FlatToggleNext,
    },
  ],
  extras: [
    {
      id: 'stroke',
      name: 'Stroke across rows',
      note: 'Press a toggle and drag up / down over the rows: they all take the state the first one took. Columns: A, B, C.',
      Component: ToggleStrokeNext,
    },
  ],
});

/** UL2d: a time in frames at 24 / 30 / 60 fps (Tweeq InputTime). */
export const TIME_KIND = defineKind<TimeValue>({
  id: 'time',
  title: 'Time',
  label: 'Start',
  initial: { frames: 855, fps: 24 },
  readout: (t) => `${formatTimecode(t.frames, t.fps)}  ${t.frames}F  @${t.fps}`,
  variants: [
    {
      id: 'A',
      name: 'Timecode',
      note: 'Drag sideways on a unit (H M S F mid-drag pick it, Q = that unit only). Click types; right-click = timecode / frames.',
      Component: TimecodeNext,
    },
    {
      id: 'B',
      name: 'Frames',
      note: 'A number field in whole frames; Q / Shift+↑ snap to a second. Hover shows the timecode inside.',
      Component: FramesNext,
    },
    {
      id: 'C',
      name: 'Timecode + clock',
      note: "A's field; while dragging, a clock shows the hands, the dragged unit's in the accent.",
      Component: (p) => <TimecodeNext {...p} clock />,
    },
  ],
});

export const INPUT_KINDS: readonly AnyInputKind[] = [COLOR_KIND, TOGGLE_KIND, TIME_KIND, KNOB_KIND];
