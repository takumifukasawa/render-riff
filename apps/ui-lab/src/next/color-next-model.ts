/**
 * UL2a: the pure part of the colour input variants (ColorPopoverNext, ColorDragNext,
 * ColorStripsNext). The shared value is HSV + alpha, so the hue survives a grey or black (a hex
 * does not carry it). Drags use the same continuous speed rule as NumberFieldNext (`speedExp`
 * in number-field-next-model.ts): `exp` here is that log10 of the speed.
 */

/** Hue in degrees 0..360, the rest 0..1. */
export type Hsva = { h: number; s: number; v: number; a: number };
/** Each 0..1. */
export type Rgba = { r: number; g: number; b: number; a: number };
/** HSV + alpha, plus the RGB channels (UL2a5: R / G / B keys in variant B). */
export type Channel = 'h' | 's' | 'v' | 'a' | 'r' | 'g' | 'b';
export type ChannelSet = readonly Channel[];
export type Rect = { left: number; top: number; width: number; height: number };
export type Size = { width: number; height: number };

/** Top to bottom in the channel indicator, and the order of the inline strips. */
export const CHANNELS: ChannelSet = ['h', 's', 'v', 'a'];
/** The indicator's bands while an RGB channel is active. */
export const RGB_CHANNELS: ChannelSet = ['r', 'g', 'b', 'a'];
/** The band set a channel belongs to (alpha stays in the set it is shown with). */
export const channelSetOf = (ch: Channel, current: ChannelSet = CHANNELS): ChannelSet =>
  ch === 'r' || ch === 'g' || ch === 'b' ? RGB_CHANNELS : ch === 'a' ? current : CHANNELS;
/** Accessible names of the channels (aria-label / title only; never drawn). */
export const CHANNEL_NAMES: Record<Channel, string> = {
  h: 'Hue',
  s: 'Saturation',
  v: 'Brightness',
  a: 'Opacity',
  r: 'Red',
  g: 'Green',
  b: 'Blue',
};
/** Q snap interval per channel, in 0..1 units (hue: 15°). */
export const CHANNEL_SNAP: Record<Channel, number> = {
  h: 15 / 360,
  s: 0.1,
  v: 0.1,
  a: 0.1,
  r: 0.1,
  g: 0.1,
  b: 0.1,
};

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const wrapHue = (h: number) => ((h % 360) + 360) % 360;

export function hexToRgba(text: string): Rgba | null {
  const m = /^#?([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.exec(text.trim());
  if (!m) return null;
  let h = m[1]!.toLowerCase();
  if (h.length <= 4) h = [...h].map((c) => c + c).join('');
  const byte = (i: number) => parseInt(h.slice(i * 2, i * 2 + 2), 16) / 255;
  return { r: byte(0), g: byte(1), b: byte(2), a: h.length === 8 ? byte(3) : 1 };
}

const hex2 = (x: number) =>
  Math.round(clamp01(x) * 255)
    .toString(16)
    .padStart(2, '0');

/** `#rrggbb` when opaque, `#rrggbbaa` otherwise. */
export function rgbaToHex(c: Rgba): string {
  const rgb = `#${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}`;
  return hex2(c.a) === 'ff' ? rgb : rgb + hex2(c.a);
}

export function rgbaToHsva(c: Rgba): Hsva {
  const max = Math.max(c.r, c.g, c.b);
  const d = max - Math.min(c.r, c.g, c.b);
  let h = 0;
  if (d > 0) {
    if (max === c.r) h = 60 * (((c.g - c.b) / d + 6) % 6);
    else if (max === c.g) h = 60 * ((c.b - c.r) / d + 2);
    else h = 60 * ((c.r - c.g) / d + 4);
  }
  return { h, s: max === 0 ? 0 : d / max, v: max, a: c.a };
}

export function hsvaToRgba(c: Hsva): Rgba {
  const h = wrapHue(c.h) / 60;
  const s = clamp01(c.s);
  const v = clamp01(c.v);
  const f = (n: number) => {
    const k = (n + h) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return { r: f(5), g: f(3), b: f(1), a: clamp01(c.a) };
}

export const formatHex = (c: Hsva): string => rgbaToHex(hsvaToRgba(c));
/** The colour without its alpha (`#rrggbb`), for a fill that sits next to the alpha. */
export const formatOpaqueHex = (c: Hsva): string => formatHex({ ...c, a: 1 });

/**
 * A typed hex as HSVA, or null when it is not a colour. A grey keeps `prev`'s hue, black keeps
 * its hue and saturation: the hex has no value for them, and a drag that passes through black
 * should not jump the hue back to red.
 */
export function hsvaFromHex(text: string, prev?: Hsva): Hsva | null {
  const rgba = hexToRgba(text);
  if (!rgba) return null;
  return hsvaFromRgba(rgba, prev);
}

/** RGBA as HSVA; a grey keeps `prev`'s hue, black its hue and saturation (see hsvaFromHex). */
export function hsvaFromRgba(rgba: Rgba, prev?: Hsva): Hsva {
  const c = rgbaToHsva(rgba);
  if (!prev) return c;
  if (c.v === 0) return { ...c, h: prev.h, s: prev.s };
  if (c.s === 0) return { ...c, h: prev.h };
  return c;
}

/** A channel as 0..1 (hue / 360). */
export function channelValue(c: Hsva, ch: Channel): number {
  if (ch === 'h') return c.h / 360;
  if (ch === 'r' || ch === 'g' || ch === 'b') return hsvaToRgba(c)[ch];
  return c[ch];
}

/** The colour with one channel set from 0..1 (clamped). An RGB channel keeps the hue through a
 * grey, like a typed hex. */
export function withChannel(c: Hsva, ch: Channel, t: number): Hsva {
  const x = clamp01(t);
  if (ch === 'h') return { ...c, h: x * 360 };
  if (ch === 'r' || ch === 'g' || ch === 'b') return hsvaFromRgba({ ...hsvaToRgba(c), [ch]: x }, c);
  return { ...c, [ch]: x };
}

/** Snap a 0..1 channel value to its Q interval (hue wraps 360° to 0°). */
export function snapChannelValue(ch: Channel, t: number): number {
  const step = CHANNEL_SNAP[ch];
  const s = Math.round(t / step) * step;
  return ch === 'h' ? (s >= 1 - 1e-9 ? 0 : s) : clamp01(s);
}

/** The colour with these channels snapped to their Q intervals. */
export const snapChannels = (c: Hsva, chs: readonly Channel[]): Hsva =>
  chs.reduce((acc, ch) => withChannel(acc, ch, snapChannelValue(ch, channelValue(acc, ch))), c);

/**
 * A relative drag of `dx` px on one channel: the whole channel over `widthPx` at x1 (like a ranged
 * NumberFieldNext), times 10^exp. Hue wraps around; the others stop at their ends.
 */
export function channelDrag(c: Hsva, ch: Channel, dx: number, exp: number, widthPx: number): Hsva {
  const dt = (dx / Math.max(1, widthPx)) * 10 ** exp;
  if (ch === 'h') return { ...c, h: wrapHue(c.h + dt * 360) };
  return withChannel(c, ch, channelValue(c, ch) + dt);
}

/** A keyboard nudge of `d` (0..1 units) on one channel: hue wraps around, the others stop. */
export function nudgeChannel(c: Hsva, ch: Channel, d: number): Hsva {
  const t = channelValue(c, ch) + d;
  return withChannel(c, ch, ch === 'h' ? ((t % 1) + 1) % 1 : t);
}

/** A focused ← → on a channel (UL2a5, Tweeq sizes): 0.01, Shift = the Q interval, Alt = 0.001. */
export function channelKeyStep(ch: Channel, size: 'step' | 'snap' | 'fine'): number {
  return size === 'snap' ? CHANNEL_SNAP[ch] : size === 'fine' ? 0.001 : 0.01;
}

/** Which channel band of a box `height` px tall lies under `y` (px from its top; top = H). */
export function channelAtY(y: number, height: number, set: ChannelSet = CHANNELS): Channel {
  const i = Math.floor((y / Math.max(1, height)) * set.length);
  return set[Math.min(set.length - 1, Math.max(0, i))]!;
}

/** Saturation (left to right) and value (bottom to top) under a point of the plane. */
export function planeAt(x: number, y: number, r: Rect): { s: number; v: number } {
  return {
    s: clamp01((x - r.left) / Math.max(1, r.width)),
    v: clamp01(1 - (y - r.top) / Math.max(1, r.height)),
  };
}

/** 0..1 along a horizontal strip. */
export const stripAt = (x: number, r: Pick<Rect, 'left' | 'width'>): number =>
  clamp01((x - r.left) / Math.max(1, r.width));

/** The CSS gradient of a channel's strip at colour `c` (alpha goes over a checkerboard). */
export function stripGradient(c: Hsva, ch: Channel): string {
  const g = (...stops: string[]) => `linear-gradient(90deg, ${stops.join(', ')})`;
  switch (ch) {
    case 'h':
      return g(...[0, 60, 120, 180, 240, 300, 360].map((h) => formatHex({ h, s: 1, v: 1, a: 1 })));
    case 's':
      return g(formatHex({ ...c, s: 0, a: 1 }), formatHex({ ...c, s: 1, a: 1 }));
    case 'v':
      return g(formatHex({ ...c, v: 0, a: 1 }), formatHex({ ...c, v: 1, a: 1 }));
    case 'a':
      return g(formatHex({ ...c, a: 0 }), formatHex({ ...c, a: 1 }));
    case 'r':
    case 'g':
    case 'b': {
      const rgb = { ...hsvaToRgba(c), a: 1 };
      return g(rgbaToHex({ ...rgb, [ch]: 0 }), rgbaToHex({ ...rgb, [ch]: 1 }));
    }
  }
}

/** Gap between the anchor and the popover, and the margin it keeps from the viewport edges. */
export const POPOVER_GAP_PX = 4;
export const POPOVER_MARGIN_PX = 8;

/**
 * Where a popover of `size` goes for `anchor` (viewport px): below, left edges aligned; above when
 * it does not fit below but fits above; always clamped inside the viewport margin.
 */
export function placePopover(anchor: Rect, size: Size, view: Size): { left: number; top: number } {
  const m = POPOVER_MARGIN_PX;
  const below = anchor.top + anchor.height + POPOVER_GAP_PX;
  const above = anchor.top - POPOVER_GAP_PX - size.height;
  let top = below;
  if (below + size.height > view.height - m && above >= m) top = above;
  top = Math.max(m, Math.min(top, view.height - m - size.height));
  const left = Math.max(m, Math.min(anchor.left, view.width - m - size.width));
  return { left, top };
}

/** Recent colours: newest first, no duplicates, at most `limit`. */
export const pushRecent = (list: readonly string[], hex: string, limit: number): string[] =>
  [hex, ...list.filter((x) => x !== hex)].slice(0, limit);

// ---------- hue wheel (variant E) ----------
// A square box holds a hue ring and, inside it, a saturation / value square. All sizes are
// fractions of the box side so the maths does not depend on the pixel size.

export const WHEEL_RING_OUTER = 0.5;
export const WHEEL_RING_INNER = 0.4;
/** half the side of the inner square: it sits inside the ring with a small gap */
export const WHEEL_SQUARE_HALF = 0.26;
export type WheelZone = 'ring' | 'square';
export type Point = { x: number; y: number };

const wheelOffset = (x: number, y: number, r: Rect): Point => ({
  x: (x - (r.left + r.width / 2)) / Math.max(1, r.width),
  y: (y - (r.top + r.height / 2)) / Math.max(1, r.height),
});

/** Hue (0..360, 0 at the top, clockwise) of the direction from the centre to the pointer. */
export function wheelHueAt(x: number, y: number, r: Rect): number {
  const o = wheelOffset(x, y, r);
  if (o.x === 0 && o.y === 0) return 0;
  const deg = (Math.atan2(o.x, -o.y) * 180) / Math.PI;
  return (deg + 360) % 360;
}

/** Centre of the ring handle for `hue`, as fractions (0..1) of the box. */
export function wheelHuePoint(hue: number): Point {
  const rad = (((hue % 360) + 360) % 360) * (Math.PI / 180);
  const mid = (WHEEL_RING_OUTER + WHEEL_RING_INNER) / 2;
  return { x: 0.5 + Math.sin(rad) * mid, y: 0.5 - Math.cos(rad) * mid };
}

/** Which part a press at the pointer starts on: the ring, the inner square, or neither. */
export function wheelZoneAt(x: number, y: number, r: Rect): WheelZone | null {
  const o = wheelOffset(x, y, r);
  const d = Math.hypot(o.x, o.y);
  if (Math.abs(o.x) <= WHEEL_SQUARE_HALF && Math.abs(o.y) <= WHEEL_SQUARE_HALF) return 'square';
  if (d >= WHEEL_RING_INNER && d <= WHEEL_RING_OUTER) return 'ring';
  return null;
}

/** Saturation / value under the pointer inside the square; outside it clamps to the nearest edge. */
export function wheelSquareAt(x: number, y: number, r: Rect): { s: number; v: number } {
  const o = wheelOffset(x, y, r);
  const side = WHEEL_SQUARE_HALF * 2;
  return {
    s: clamp01((o.x + WHEEL_SQUARE_HALF) / side),
    v: clamp01(1 - (o.y + WHEEL_SQUARE_HALF) / side),
  };
}

/** Centre of the inner handle for s / v, as fractions (0..1) of the box. */
export const wheelSquarePoint = (s: number, v: number): Point => ({
  x: 0.5 + (clamp01(s) - 0.5) * WHEEL_SQUARE_HALF * 2,
  y: 0.5 + (0.5 - clamp01(v)) * WHEEL_SQUARE_HALF * 2,
});

// ---------- hue disc (variant F) ----------
// A filled disc fills the box: angle = hue (0 at the top, clockwise), distance from the centre =
// saturation (0 at the centre, 1 at the edge). The brightness is a separate strip.

/** Hue and saturation under the pointer; outside the disc the saturation clamps to 1. */
export function discAt(x: number, y: number, r: Rect, fallbackHue = 0): { h: number; s: number } {
  const o = wheelOffset(x, y, r);
  const d = Math.hypot(o.x, o.y);
  return { h: d === 0 ? fallbackHue : wheelHueAt(x, y, r), s: clamp01(d / 0.5) };
}

/** Centre of the disc handle for h / s, as fractions (0..1) of the box. */
export function discPoint(h: number, s: number): Point {
  const rad = (((h % 360) + 360) % 360) * (Math.PI / 180);
  const d = clamp01(s) * 0.5;
  return { x: 0.5 + Math.sin(rad) * d, y: 0.5 - Math.cos(rad) * d };
}

// ---------- modifier keys on absolute picks (planes, wheel, disc, pick strips) ----------

/**
 * A press on a plane / strip / wheel sets the value under the pointer (absolute). Once Shift or
 * Alt is held (factor != 1) the pick turns relative for the rest of the drag: a "virtual pointer"
 * moves by the pointer's motion times the factor, kept inside the box, and the value is read under
 * it. Releasing the key keeps it relative at x1 so the value does not jump back to the pointer.
 */
export type VirtualPointer = { eff: Point; last: Point; relative: boolean };

export const startVirtualPointer = (p: Point): VirtualPointer => ({
  eff: p,
  last: p,
  relative: false,
});

export function moveVirtualPointer(
  vp: VirtualPointer,
  p: Point,
  factor: number,
  box: Rect,
): VirtualPointer {
  const relative = vp.relative || factor !== 1;
  if (!relative) return { eff: p, last: p, relative };
  const cx = (x: number) => Math.min(box.left + box.width, Math.max(box.left, x));
  const cy = (y: number) => Math.min(box.top + box.height, Math.max(box.top, y));
  return {
    eff: {
      x: cx(vp.eff.x + (p.x - vp.last.x) * factor),
      y: cy(vp.eff.y + (p.y - vp.last.y) * factor),
    },
    last: p,
    relative,
  };
}
