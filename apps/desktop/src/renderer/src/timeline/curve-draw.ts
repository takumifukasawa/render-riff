/**
 * Curves painter (CE4, decision 0033 D5 / D10 / D15): the value axis and grid, the shown curves
 * (`curvePath` per clip, dashed `hold` to the next clip, shaded clip ease ranges), channel letters,
 * keys, the handles of selected keys, the readout and the selection / invalid marks, on a 2D
 * canvas. Only the visible time range is drawn; the bound curves come from the `curve-view` memo,
 * so a redraw binds nothing unless a curve's keys changed. Colours and sizes come in through
 * `TimelineTokens` (`tokens.curves`), never literals. Plain data + functions.
 */
import {
  curvePath,
  evalCurve,
  speedMilliOf,
  ticksPerFrame as ticksPerFrameOf,
  type BoundCurve,
  type Extrapolation,
  type TimelineAsset,
} from '@render-riff/timeline';
import type { SceneRegistry } from '@render-riff/scene';
import { curveColor, drawEndLine, type TimelineTokens } from '../kit';
import { keyHandles } from './curve-hit';
import { keyGlyphs, traceKeyGlyph } from './key-glyph';
import {
  curveInstances,
  cycleTicksOfInstance,
  instanceCurve,
  isFirstCycleKey,
  isRetimedInstance,
  keyTickOf,
  localTickOfInstance,
  unwrappedLocalTickOf,
  valueToY,
  type CurveInstance,
  type CurvesScale,
  type ShownCurve,
} from './curve-view';
import { keyRefId, type GestureClip } from './gesture-refs';
import { drawCycleDividers, GHOST_ALPHA } from './lane-draw';
import { rulerTicks, tickToX, xToTick } from './view-model-time';
import { channelLabel, isColourCurve } from './view-model-rows';

/** Keys nearer than this (px) to the last drawn one on a curve are not drawn again (a selected key always is). */
export const CURVE_KEY_MIN_PX = 2;
/** Smallest distance (px) between two value grid lines. */
export const GRID_MIN_PX = 40;
/** Half the side (px) of a handle's end mark. */
const HANDLE_MARK_PX = 3;
/** Padding (px) around the readout text and from the canvas edges. */
const PAD = 4;

/** Drawn in the corner when no curve is drawn (RC2 M4). */
export const EMPTY_HINT = 'No curves shown. Pick a row with number keys, or select keys.';

/** What the painter marks (selected keys: `keyRefId`; `invalid`: the drag is at a position it cannot apply). */
export type CurvesMarks = {
  readonly keys: ReadonlySet<string>;
  readonly invalid: boolean;
};

/** The hover / drag readout: a text box with its corner at the pointer. */
export type CurvesReadout = { readonly x: number; readonly y: number; readonly text: string };

export type CurvesScene = {
  asset: TimelineAsset;
  scale: CurvesScale;
  /** The curves to draw, in draw order (the last is on top): `visibleCurves(session)`. */
  curves: readonly ShownCurve[];
  /** Timeline length in ticks (the end line). */
  duration: number;
  /** Ids of declared params of type `color` (channel letters r / g / b / a). */
  colorParams?: ReadonlySet<string> | null;
  marks?: CurvesMarks;
  readout?: CurvesReadout | null;
};

/** What a redraw did (tests, bench). */
export type CurvesDrawStats = { curves: number; vertices: number; keys: number; handles: number };

/** The grid step (value units) of 1 / 2 / 5 x 10^n that keeps lines at least `minPx` apart. */
export function gridStep(pxPerValue: number, minPx = GRID_MIN_PX): number {
  const raw = minPx / pxPerValue;
  const mag = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 5, 10]) if (m * mag >= raw) return m * mag;
  return 10 * mag;
}

/** Decimals that show multiples of `step` exactly. */
export const stepDecimals = (step: number): number =>
  Math.max(0, Math.min(8, Math.ceil(-Math.log10(step) - 1e-9)));

const hueColor = (t: NonNullable<TimelineTokens['curves']>, hue: ShownCurve['hue']): string =>
  hue.startsWith('scalar-')
    ? curveColor(t, Number(hue.slice(7)) - 1)
    : curveColor(t, hue as 'x' | 'y' | 'z' | 'w');

/**
 * The text at a curve's right end: the letter x y z w, or r g b a when the curve is colour (a
 * param track's declared type, `colorParams`, or a component prop of kind `color` in `registry`;
 * never by name); `value` for a single-value curve. When several properties are shown the
 * property's short name leads (`Pos x`, `Scl x`); a single-value curve is just that name.
 */
export function curveLabelOf(
  asset: TimelineAsset,
  c: ShownCurve,
  colorParams?: ReadonlySet<string> | null,
  registry?: SceneRegistry,
): string {
  const track = asset.tracks.find((t) => t.id === c.trackId);
  let color = track?.kind === 'param' && !!colorParams?.has(track.param);
  if (!color && track?.kind === 'property') {
    const curve = curveInstances(asset, c)[0]?.curve;
    color =
      !!curve &&
      isColourCurve(
        track.id,
        curve as { component?: string; property?: string },
        colorParams,
        registry,
      );
  }
  const letter = channelLabel(c.channel, color);
  if (c.prop == null) return letter;
  return c.channel === undefined ? c.prop : `${c.prop} ${letter}`;
}

/** The value axis lines (and labels) and the frame lines. */
function drawGrid(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: TimelineTokens,
  s: CurvesScene,
): void {
  const ct = t.curves!;
  const sc = s.scale;
  const tpf = ticksPerFrameOf(s.asset.tickResolution, s.asset.displayRate);
  if (tpf !== undefined) {
    ctx.fillStyle = ct.grid;
    for (const k of rulerTicks(sc, w, tpf, s.asset.displayRate)) {
      if (k.major) ctx.fillRect(Math.round(k.x), 0, t.lineW, h);
    }
  }
  const step = gridStep(sc.pxPerValue);
  const top = sc.valueTop;
  const bottom = top - h / sc.pxPerValue;
  const dec = stepDecimals(step);
  ctx.font = t.font;
  ctx.textBaseline = 'top';
  for (let i = Math.ceil(bottom / step); i * step <= top; i++) {
    const v = i * step;
    const y = Math.round(valueToY(sc, v));
    ctx.fillStyle = v === 0 ? ct.zero : ct.grid;
    ctx.fillRect(0, y, w, t.lineW);
    ctx.fillStyle = t.rulerFg;
    ctx.fillText((Math.abs(v) < step * 1e-9 ? 0 : v).toFixed(dec), PAD, y + 1);
  }
}

function polyline(
  ctx: CanvasRenderingContext2D,
  pts: readonly (readonly [number, number])[],
): void {
  ctx.beginPath();
  for (let i = 0; i < pts.length; i++) {
    const [x, y] = pts[i]!;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
}

/** First index of `xs` with `xs[i] >= tick`. */
function lowerBound(c: BoundCurve, tick: number): number {
  let lo = 0;
  let hi = c.count;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (c.xs[mid]! < tick) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

type Drawn = { vertices: number; keys: number; handles: number };

/**
 * LS2b: the polyline of loop cycle `n` (0 when the clip has no loop) of a clip with speed / loop,
 * clipped to the view, the cycle and the clip end: `u` runs over `[0, loop.ticks]` (or the
 * clip-local range of a partial last cycle) and every vertex sits at `keyTickOf(inst, u, n)`.
 * Before the first / after the last key the curve holds flat (`evalCurve`). Empty when nothing of
 * the cycle is in view.
 */
function retimedCyclePoints(
  sc: CurvesScale,
  inst: CurveInstance,
  bound: BoundCurve,
  n: number,
  viewFrom: number,
  viewTo: number,
): [number, number][] {
  const L = inst.time.loop?.ticks ?? Infinity;
  const cycle = cycleTicksOfInstance(inst);
  const end = inst.clipStart + inst.clipDuration;
  const cs = inst.clipStart + n * cycle;
  const ce = cycle > 0 ? Math.min(end, cs + cycle) : end;
  const base = n * (cycle > 0 ? L : 0);
  const uFrom = Math.max(0, unwrappedLocalTickOf(inst, Math.max(viewFrom, cs)) - base);
  const uTo = Math.min(L, unwrappedLocalTickOf(inst, Math.min(viewTo, ce)) - base);
  if (!(uTo > uFrom)) return [];
  const speed = speedMilliOf(inst.time) / 1000;
  const at = (u: number, v: number): [number, number] => [
    tickToX(sc, keyTickOf(inst, u, n)),
    valueToY(sc, v),
  ];
  const pts: [number, number][] = [at(uFrom, evalCurve(bound, uFrom))];
  const path = curvePath(bound, {
    fromTick: uFrom,
    toTick: uTo,
    ticksPerPixel: speed / sc.pxPerTick,
  });
  for (let i = 0; i < path.ticks.length; i++) {
    const u = path.ticks[i]!;
    if (u > uFrom && u < uTo) pts.push(at(u, path.values[i]!));
  }
  pts.push(at(uTo, evalCurve(bound, uTo)));
  return pts;
}

/**
 * LS2b (Q-LS2 a): the keys of loop cycles 1.. (u < loop.ticks, before the clip end) at
 * `GHOST_ALPHA`, never selected; decimated by `CURVE_KEY_MIN_PX` like the first cycle.
 */
function drawGhostKeys(
  ctx: CanvasRenderingContext2D,
  t: TimelineTokens,
  sc: CurvesScale,
  inst: CurveInstance,
  bound: BoundCurve,
  color: string,
  viewFrom: number,
  viewTo: number,
  w: number,
): void {
  const cycle = cycleTicksOfInstance(inst);
  const L = inst.time.loop!.ticks;
  const end = inst.clipStart + inst.clipDuration;
  const margin = (t.keyR + t.lineW) / sc.pxPerTick;
  ctx.globalAlpha = GHOST_ALPHA;
  ctx.fillStyle = color;
  ctx.strokeStyle = t.keyEdge;
  let lastX = -Infinity;
  // cycles narrower than a pixel: one per pixel (as the ghost curves)
  const step = Math.max(1, Math.ceil(1 / (cycle * sc.pxPerTick)));
  const n0 = Math.max(1, Math.floor((viewFrom - margin - inst.clipStart) / cycle));
  for (let n = n0; ; n += step) {
    const cs = inst.clipStart + n * cycle;
    if (cs >= end || cs > viewTo + margin) break;
    for (let i = 0; i < bound.count; i++) {
      const u = bound.xs[i]!;
      if (u < 0) continue;
      if (u >= L) break;
      const abs = keyTickOf(inst, u, n);
      if (abs >= end || abs > viewTo + margin) break;
      if (abs < viewFrom - margin) continue;
      const x = tickToX(sc, abs);
      if (x - lastX < CURVE_KEY_MIN_PX || x > w + t.keyR) continue;
      lastX = x;
      const g = keyGlyphs(
        i > 0 ? (inst.keys[i - 1]?.interpolation ?? null) : null,
        inst.keys[i]?.interpolation ?? null,
      );
      traceKeyGlyph(ctx, g.left, g.right, x, valueToY(sc, bound.values[i]!), t.keyR);
      ctx.fill();
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
  ctx.strokeStyle = color;
}

function drawCurve(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: TimelineTokens,
  s: CurvesScene,
  curve: ShownCurve,
  selectedKeys: ReadonlySet<string> | undefined,
  out: Drawn,
): void {
  const ct = t.curves!;
  const sc = s.scale;
  const color = hueColor(ct, curve.hue);
  const track = s.asset.tracks.find((tr) => tr.id === curve.trackId);
  if (!track || (track.kind !== 'property' && track.kind !== 'param')) return;
  const defExtrap: Extrapolation = track.kind === 'property' ? 'hold' : 'none';
  const insts = curveInstances(s.asset, curve);
  const viewFrom = xToTick(sc, 0);
  const viewTo = xToTick(sc, w);
  const tpp = 1 / sc.pxPerTick;
  const clips = track.clips as GestureClip[];
  let lastY: number | null = null;

  for (let n = 0; n < insts.length; n++) {
    const inst: CurveInstance = insts[n]!;
    const clip = clips.find((c) => c.id === inst.clip.clipId)!;
    const start = inst.clipStart;
    const end = start + inst.clipDuration;
    const bound = instanceCurve(s.asset, inst);
    if (bound.count === 0 || Number.isNaN(bound.values[0]!)) continue;
    const prev = n > 0 ? insts[n - 1]! : null;
    const next = n < insts.length - 1 ? insts[n + 1]! : null;
    const visible = end >= viewFrom && start <= viewTo;

    const retimed = isRetimedInstance(inst);
    // value at the curve's right end: the last clip that starts before the right edge
    if (start <= viewTo)
      lastY = valueToY(sc, evalCurve(bound, localTickOfInstance(inst, Math.min(viewTo, end))));

    // the clip's ease ranges
    if (visible) {
      ctx.fillStyle = ct.easeShade;
      for (const [a, b] of [
        [start, start + (clip.easeIn?.ticks ?? 0)],
        [end - (clip.easeOut?.ticks ?? 0), end],
      ] as const) {
        if (b <= a) continue;
        const x0 = tickToX(sc, a);
        ctx.fillRect(x0, 0, tickToX(sc, b) - x0, h);
      }
    }

    ctx.strokeStyle = color;
    ctx.lineWidth = t.lineW;
    // LS2b: a clip with speed / loop holds the value it shows at its edges (u at r = 0 / duration)
    const firstY = valueToY(
      sc,
      retimed ? evalCurve(bound, localTickOfInstance(inst, start)) : bound.values[0]!,
    );
    const lastKeyY = valueToY(
      sc,
      retimed ? evalCurve(bound, localTickOfInstance(inst, end)) : bound.values[bound.count - 1]!,
    );
    const pre = clip.preExtrapolation ?? defExtrap;
    const post = clip.postExtrapolation ?? defExtrap;

    // dashed hold outside the clip, up to the neighbouring clip of the curve
    const dash = Math.max(1, t.endDash);
    const dashed = (pts: [number, number][]) => {
      ctx.setLineDash([dash, dash]);
      polyline(ctx, pts);
      ctx.setLineDash([]);
    };
    // the gap between two clips is drawn once: by the earlier clip's post hold when that holds
    const prevClip = prev ? clips.find((c) => c.id === prev.clip.clipId) : undefined;
    const gapDrawnByPrev = !!prevClip && (prevClip.postExtrapolation ?? defExtrap) === 'hold';
    if (pre === 'hold' && !gapDrawnByPrev) {
      const from = prev ? prev.clipStart + prev.clipDuration : viewFrom;
      if (start > from && start >= viewFrom && from <= viewTo) {
        dashed([
          [Math.max(tickToX(sc, from), -1), firstY],
          [tickToX(sc, start), firstY],
        ]);
      }
    }
    if (post === 'hold') {
      const to = next ? next.clipStart : viewTo;
      if (to > end && end <= viewTo && to >= viewFrom) {
        dashed([
          [tickToX(sc, end), lastKeyY],
          [Math.min(tickToX(sc, to), w + 1), lastKeyY],
        ]);
      }
    }
    if (!visible) continue;

    const cycle = cycleTicksOfInstance(inst);
    if (retimed) {
      // LS2b: the first cycle solid, later loop cycles faint (ghosts), a divider at each cycle
      if (cycle > 0) {
        drawCycleDividers(
          ctx,
          t,
          sc,
          { start, duration: inst.clipDuration, cycleTicks: cycle },
          0,
          h,
          w,
        );
        ctx.strokeStyle = color;
      }
      const n0 = cycle > 0 ? Math.max(0, Math.floor((viewFrom - start) / cycle)) : 0;
      // a cycle narrower than a pixel: draw one per pixel
      const step = cycle > 0 ? Math.max(1, Math.ceil(1 / (cycle * sc.pxPerTick))) : 1;
      for (let n = n0; ; n += step) {
        const cs = start + n * cycle;
        if (cs >= end || cs > viewTo || (n > 0 && cycle <= 0)) break;
        const pts = retimedCyclePoints(sc, inst, bound, n, viewFrom, viewTo);
        if (pts.length === 0) continue;
        if (n > 0) ctx.globalAlpha = GHOST_ALPHA;
        polyline(ctx, pts);
        if (n > 0) ctx.globalAlpha = 1;
        out.vertices += pts.length;
      }
      if (cycle > 0) drawGhostKeys(ctx, t, sc, inst, bound, color, viewFrom, viewTo, w);
    } else {
      // the clip's curve: solid, held flat to the clip's edges beyond its first / last key
      const path = curvePath(bound, {
        fromTick: viewFrom - start,
        toTick: viewTo - start,
        ticksPerPixel: tpp,
      });
      const pts: [number, number][] = new Array(path.ticks.length);
      for (let i = 0; i < pts.length; i++) {
        pts[i] = [tickToX(sc, start + path.ticks[i]!), valueToY(sc, path.values[i]!)];
      }
      if (pts.length > 0) {
        if (path.ticks[0] === bound.xs[0] && bound.xs[0]! > 0)
          pts.unshift([tickToX(sc, start), firstY]);
        if (path.ticks[path.ticks.length - 1] === bound.xs[bound.count - 1]) {
          const lastTick = bound.xs[bound.count - 1]!;
          if (lastTick < inst.clipDuration) pts.push([tickToX(sc, end), lastKeyY]);
        }
        polyline(ctx, pts);
        out.vertices += pts.length;
      }
    }

    // keys of the visible range (LS2b: first-cycle keys at their timeline positions)
    const margin = (t.keyR + t.lineW) * tpp;
    const i0 = Math.max(0, lowerBound(bound, unwrappedLocalTickOf(inst, viewFrom - margin)) - 1);
    const clipSel = selectedKeys?.size
      ? [...selectedKeys].some((id) => id.startsWith(`${curve.trackId}/${clip.id}/${curve.curve}/`))
      : false;
    let lastX = -Infinity;
    for (let i = i0; i < bound.count; i++) {
      const tick = bound.xs[i]!;
      const abs = keyTickOf(inst, tick);
      if (abs > viewTo + margin) break;
      if (!isFirstCycleKey(inst, tick)) continue;
      const x = tickToX(sc, abs);
      const ref = { trackId: curve.trackId, clipId: clip.id, curve: curve.curve, tick };
      const picked = clipSel && selectedKeys!.has(keyRefId(ref));
      if (!picked && x - lastX < CURVE_KEY_MIN_PX) continue;
      lastX = x;
      const y = valueToY(sc, bound.values[i]!);
      const g = keyGlyphs(
        i > 0 ? (inst.keys[i - 1]?.interpolation ?? null) : null,
        inst.keys[i]?.interpolation ?? null,
      );
      traceKeyGlyph(ctx, g.left, g.right, x, y, t.keyR);
      ctx.fillStyle = picked ? (s.marks!.invalid ? t.invalid : t.keySelected) : color;
      ctx.fill();
      ctx.strokeStyle = t.keyEdge;
      ctx.stroke();
      out.keys++;
      if (picked) {
        for (const g of keyHandles(s.asset, sc, ref)) {
          ctx.strokeStyle = ct.handle;
          ctx.beginPath();
          ctx.moveTo(g.keyX, g.keyY);
          ctx.lineTo(g.x, g.y);
          ctx.stroke();
          ctx.fillStyle = ct.handle;
          ctx.fillRect(
            g.x - HANDLE_MARK_PX,
            g.y - HANDLE_MARK_PX,
            2 * HANDLE_MARK_PX,
            2 * HANDLE_MARK_PX,
          );
          out.handles++;
        }
        ctx.strokeStyle = color;
      }
    }
  }

  // the channel letter at the curve's right end
  if (lastY !== null) {
    ctx.fillStyle = color;
    ctx.font = t.font;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    ctx.fillText(
      curveLabelOf(s.asset, curve, s.colorParams),
      w - PAD,
      Math.min(Math.max(lastY - PAD, 12), h - PAD),
    );
    ctx.textAlign = 'left';
  }
}

/**
 * The Curves canvas: background, value axis + grid, the end line, the shown curves, the readout.
 * Returns what it drew.
 */
export function drawCurves(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: TimelineTokens,
  s: CurvesScene,
): CurvesDrawStats {
  ctx.fillStyle = t.laneBg;
  ctx.fillRect(0, 0, w, h);
  const stats: CurvesDrawStats = { curves: 0, vertices: 0, keys: 0, handles: 0 };
  if (!t.curves) return stats;
  drawGrid(ctx, w, h, t, s);
  drawEndLine(ctx, t, tickToX(s.scale, s.duration), w, h);
  const out: Drawn = { vertices: 0, keys: 0, handles: 0 };
  if (s.curves.length === 0) {
    ctx.font = t.font;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    ctx.fillStyle = t.rulerFg;
    ctx.fillText(EMPTY_HINT, PAD * 2, PAD * 2);
  }
  for (const c of s.curves) {
    drawCurve(ctx, w, h, t, s, c, s.marks?.keys, out);
    stats.curves++;
  }
  stats.vertices = out.vertices;
  stats.keys = out.keys;
  stats.handles = out.handles;
  if (s.readout) {
    ctx.font = t.font;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    const tw = ctx.measureText(s.readout.text).width;
    const bw = tw + 2 * PAD;
    const bh = parseFloat(t.font) * 1.4 + 2 * PAD || 20;
    const x = Math.max(0, Math.min(s.readout.x + 10, w - bw));
    const y = Math.max(0, Math.min(s.readout.y + 10, h - bh));
    ctx.fillStyle = t.rulerBg;
    ctx.fillRect(x, y, bw, bh);
    ctx.strokeStyle = t.clipEdge;
    ctx.lineWidth = t.lineW;
    ctx.strokeRect(x, y, bw, bh);
    ctx.fillStyle = t.rulerFg;
    ctx.fillText(s.readout.text, x + PAD, y + PAD);
  }
  return stats;
}
