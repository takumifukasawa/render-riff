/**
 * Timeline panel Curves view model (decision 0033 D1 / D2 / D9): the value axis next to the shared
 * time viewport, the shown curve set (sticky, swatch hide), the curve instances of the document,
 * a bound-curve memo and framing (F / A). Plain data + functions, no React / DOM.
 *
 * A shown curve is one curve identity of one track, `(trackId, curve)` with `curve` the selection
 * string of `KeyRef.curve` / `RowKey.curve`; it spans every clip of the track holding that curve
 * (its instances). Ticks here are absolute unless a name says "relative" (keys store clip-relative
 * ticks). y grows downward: `valueTop` is the value at y = 0.
 */
import {
  bindCurve,
  bindEasings,
  curvePath,
  localTickAt,
  speedMilliOf,
  timelineTicksOf,
  type BoundCurve,
  type BoundEasings,
  type CurvesViewRange,
  type RetimedClip,
  type TimelineAsset,
  type TimelineKey,
} from '@render-riff/timeline';
import {
  assetTicksPerFrame,
  curveIdOf,
  keyRefId,
  resolveKeyRef,
  type AnyCurve,
  type ClipRef,
  type GestureClip,
  type KeyRef,
} from './gesture-refs';
import { MAX_PX_PER_FRAME, MIN_PX_PER_FRAME, xToTick, type Viewport } from './view-model-time';

// ---- scale -------------------------------------------------------------------------------------

/** The Curves canvas mapping: the shared time viewport plus the value axis. */
export type CurvesScale = Viewport & {
  /** The value at y = 0 (top edge). */
  readonly valueTop: number;
  /** Pixels per value unit (> 0). */
  readonly pxPerValue: number;
};

export const valueToY = (s: CurvesScale, value: number): number =>
  (s.valueTop - value) * s.pxPerValue;
export const yToValue = (s: CurvesScale, y: number): number => s.valueTop - y / s.pxPerValue;

/** The visible window of a canvas `widthPx` x `heightPx` (absolute ticks, value units). */
export function curvesViewRange(
  s: CurvesScale,
  widthPx: number,
  heightPx: number,
): CurvesViewRange {
  return {
    tickFrom: s.originTick,
    tickTo: xToTick(s, widthPx),
    valueFrom: yToValue(s, heightPx),
    valueTo: s.valueTop,
  };
}

// ---- curves of the document --------------------------------------------------------------------

/** A curve identity of one track (`curve` as `KeyRef.curve`). */
export type CurveId = { readonly trackId: string; readonly curve: string };
export const curveIdKey = (c: CurveId): string => `${c.trackId}/${c.curve}`;
/** The curve identity a key ref belongs to. */
export const curveIdOfKey = (r: KeyRef): string => `${r.trackId}/${r.curve}`;

/** One clip's copy of a curve. */
export type CurveInstance = {
  readonly clip: ClipRef;
  readonly clipStart: number;
  readonly clipDuration: number;
  readonly curveIndex: number;
  readonly curve: AnyCurve;
  readonly keys: readonly TimelineKey[];
  /** LS2b: the clip's duration / speed / loop (the clip itself), for the LS1 time helpers. */
  readonly time: RetimedClip;
};

// ---- clip-local time (LS2b, plan f2-w2-draft.md slice LS) --------------------------------------

/** Whether the instance's clip has speed or loop (else every helper below is the identity map). */
export const isRetimedInstance = (inst: CurveInstance): boolean =>
  inst.time.loop !== undefined || speedMilliOf(inst.time) !== 1000;

/** Absolute (timeline) tick of clip-local tick `u` in loop cycle `cycle` (may be fractional). */
export const keyTickOf = (inst: CurveInstance, u: number, cycle = 0): number =>
  inst.clipStart + timelineTicksOf(inst.time, u, cycle);

/** The clip-local tick the instance's curve is evaluated at, at absolute tick `abs`. */
export const localTickOfInstance = (inst: CurveInstance, abs: number): number =>
  localTickAt(inst.time, abs - inst.clipStart);

/**
 * The clip-local tick at absolute tick `abs` without the loop's wrap (monotonic in `abs`): the
 * range search over the first cycle's keys.
 */
export const unwrappedLocalTickOf = (inst: CurveInstance, abs: number): number =>
  localTickAt({ duration: inst.time.duration, speed: inst.time.speed }, abs - inst.clipStart);

/**
 * Whether a key at clip-local `u` is shown and editable (Q-LS2 a, as the dope sheet): every key of
 * a plain clip; with speed / loop the keys with `0 <= u <= loop.ticks` (later cycles are ghosts).
 */
export const isFirstCycleKey = (inst: CurveInstance, u: number): boolean =>
  !isRetimedInstance(inst) || (u >= 0 && u <= (inst.time.loop?.ticks ?? Infinity));

/** Loop cycle length in timeline ticks (0: no loop). */
export const cycleTicksOfInstance = (inst: CurveInstance): number =>
  inst.time.loop ? timelineTicksOf(inst.time, inst.time.loop.ticks) : 0;

const isNumberCurve = (c: AnyCurve): boolean => typeof c.keys[0]?.value === 'number';

/** Every clip of the track that holds the curve, in clip order. */
export function curveInstances(asset: TimelineAsset, id: CurveId): CurveInstance[] {
  const track = asset.tracks.find((t) => t.id === id.trackId);
  if (!track || (track.kind !== 'property' && track.kind !== 'param')) return [];
  const out: CurveInstance[] = [];
  for (const clip of track.clips as GestureClip[]) {
    const curves = clip.curves ?? [];
    for (let i = 0; i < curves.length; i++) {
      const c = curves[i]!;
      if (curveIdOf(c) !== id.curve) continue;
      out.push({
        clip: { trackId: track.id, clipId: clip.id },
        clipStart: clip.start,
        clipDuration: clip.duration,
        curveIndex: i,
        curve: c,
        keys: c.keys,
        time: clip,
      });
      break;
    }
  }
  return out;
}

/** Whether the curve holds numbers (non-number curves are not drawn, 0033 D6). */
export function isNumberCurveId(asset: TimelineAsset, id: CurveId): boolean {
  const inst = curveInstances(asset, id);
  return inst.length > 0 && inst.every((i) => isNumberCurve(i.curve));
}

/** Every number curve identity of the document, in track / clip / curve order. */
export function numberCurveIds(asset: TimelineAsset): CurveId[] {
  const seen = new Set<string>();
  const out: CurveId[] = [];
  for (const track of asset.tracks) {
    if (track.kind !== 'property' && track.kind !== 'param') continue;
    for (const clip of track.clips as GestureClip[])
      for (const c of clip.curves ?? []) {
        if (!isNumberCurve(c)) continue;
        const id = { trackId: track.id, curve: curveIdOf(c) };
        const k = curveIdKey(id);
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(id);
      }
  }
  return out;
}

// ---- bound-curve memo (0033 D15) ---------------------------------------------------------------

const easingMemo = new WeakMap<object, BoundEasings>();

/** The asset's bound custom easings (memoised per `easings` object; undefined when none). */
export function assetEasings(asset: TimelineAsset): BoundEasings | undefined {
  const e = asset.easings;
  if (!e) return undefined;
  let b = easingMemo.get(e);
  if (!b) easingMemo.set(e, (b = bindEasings(e)));
  return b;
}

type MemoEntry = { tickResolution: number; easings: BoundEasings | undefined; curve: BoundCurve };
const curveMemo = new WeakMap<readonly TimelineKey[], MemoEntry>();
let binds = 0;
/** How many curves were bound (tests: one bind per changed curve). */
export const curveBinds = (): number => binds;

/** The bound curve of a key list; memo key = (keys array, `tickResolution`, `easings` identity). */
export function boundCurveOf(
  keys: readonly TimelineKey[],
  tickResolution: number,
  easings: BoundEasings | undefined,
): BoundCurve {
  const m = curveMemo.get(keys);
  if (m && m.tickResolution === tickResolution && m.easings === easings) return m.curve;
  binds++;
  const curve = bindCurve(keys, tickResolution, easings);
  curveMemo.set(keys, { tickResolution, easings, curve });
  return curve;
}

/**
 * The bound curve of a key list of `asset`, as the evaluator binds it. Panel code evaluates curves
 * through this, never through `bindCurve` itself: without the asset's custom easings a
 * `custom:<name>` ease reads as linear, with no error (TF1).
 */
export const assetCurve = (asset: TimelineAsset, keys: readonly TimelineKey[]): BoundCurve =>
  boundCurveOf(keys, asset.tickResolution, assetEasings(asset));

/** The bound curve of an instance in its asset. */
export const instanceCurve = (asset: TimelineAsset, inst: CurveInstance): BoundCurve =>
  assetCurve(asset, inst.keys);

// ---- shown set (0033 D2) -----------------------------------------------------------------------

/** At most this many curves are shown (adjusted from CE-perf). */
export const MAX_SHOWN_CURVES = 24;

/** The colour slot of a shown curve: `--vj-timeline-curve-<hue>` (0033 D10). */
export type CurveHue = 'x' | 'y' | 'z' | 'w' | `scalar-${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8}`;

export type ShownCurve = CurveId & {
  /** `curveIdKey`. */
  readonly id: string;
  /** Channel index of the curve (undefined: a single-value curve). */
  readonly channel: number | undefined;
  readonly hue: CurveHue;
  /** Short property name (`Pos`, `Scl`, the prop key, the param id) when more than one property is shown, else null. */
  readonly prop?: string | null;
};

const XYZW: CurveHue[] = ['x', 'y', 'z', 'w'];
/** Every colour slot, in the order several properties take them (RC2 M2). */
const PALETTE: readonly CurveHue[] = [
  'x',
  'y',
  'z',
  'w',
  ...([1, 2, 3, 4, 5, 6, 7, 8] as const).map((n) => `scalar-${n}` as const),
];

function channelOf(curve: string): number | undefined {
  const c = curve.slice(curve.lastIndexOf(':') + 1);
  return c === '' ? undefined : Number(c);
}

/** The property a curve belongs to: its track and the curve id without the channel. */
const propertyKeyOf = (id: CurveId): string =>
  `${id.trackId}/${id.curve.slice(0, id.curve.lastIndexOf(':'))}`;

const TRANSFORM_SHORT: Record<string, string> = { t: 'Pos', r: 'Rot', s: 'Scl' };

/** Short name of a curve's property (the label prefix when several properties are shown). */
function propertyNameOf(id: CurveId, asset?: TimelineAsset): string {
  const prop = id.curve.slice(0, id.curve.lastIndexOf(':'));
  if (prop === '') {
    const track = asset?.tracks.find((t) => t.id === id.trackId);
    return track?.kind === 'param' ? track.param : id.trackId;
  }
  if (prop.startsWith('transform.')) return TRANSFORM_SHORT[prop.slice(10)] ?? prop;
  return prop.slice(prop.lastIndexOf('/') + 1);
}

/**
 * Shown curves with their colour slots. One property: channels 0-3 x / y / z / w, the rest
 * scalar-1..8 in order. Several properties: a distinct slot per curve (in order, wrapping after 12)
 * and the property's short name, so overlaid curves of different properties tell apart (RC2 M2).
 * `asset` only names param tracks.
 */
export function toShownCurves(ids: readonly CurveId[], asset?: TimelineAsset): ShownCurve[] {
  const multi = new Set(ids.map(propertyKeyOf)).size > 1;
  let scalar = 0;
  return ids.map((id, i) => {
    const channel = channelOf(id.curve);
    let hue: CurveHue;
    if (multi) hue = PALETTE[i % PALETTE.length]!;
    else if (channel !== undefined && channel < 4) hue = XYZW[channel]!;
    else hue = `scalar-${((scalar++ % 8) + 1) as 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8}`;
    return {
      trackId: id.trackId,
      curve: id.curve,
      id: curveIdKey(id),
      channel,
      hue,
      prop: multi ? propertyNameOf(id, asset) : null,
    };
  });
}

/** What the shown set needs of a picked track-list row (`Row` fits). */
export type PickedRow = {
  readonly id: string;
  readonly keys: readonly {
    readonly kind: 'key' | 'marker';
    readonly trackId: string;
    readonly curve: string;
  }[];
};

export type ShownCurvesInput = {
  asset: TimelineAsset;
  /** The picked row (null: none). Channel / property / binding / param rows name their curves by their keys. */
  pickedRow: PickedRow | null;
  /** The key selection (used when no row is picked). */
  selection: readonly KeyRef[];
};

/**
 * The curves to show (0033 D2): the picked row's number curves; no picked row: the curves of the
 * selected keys; neither: every number curve. Capped at `MAX_SHOWN_CURVES` in every case.
 */
export function shownCurveIds(input: ShownCurvesInput): CurveId[] {
  const { asset, pickedRow, selection } = input;
  const seen = new Set<string>();
  const out: CurveId[] = [];
  const add = (id: CurveId) => {
    const k = curveIdKey(id);
    if (seen.has(k) || out.length >= MAX_SHOWN_CURVES) return;
    seen.add(k);
    if (isNumberCurveId(asset, id)) out.push(id);
  };
  if (pickedRow) {
    for (const k of pickedRow.keys)
      if (k.kind === 'key') add({ trackId: k.trackId, curve: k.curve });
    return out;
  }
  if (selection.length > 0) {
    for (const r of selection)
      if (resolveKeyRef(asset, r)) add({ trackId: r.trackId, curve: r.curve });
    if (out.length > 0) return out;
  }
  return numberCurveIds(asset).slice(0, MAX_SHOWN_CURVES);
}

/** The Curves session of one timeline (panel state like `collapsed`, 0033 D1 / D2). */
export type CurvesSession = {
  readonly shown: readonly ShownCurve[];
  /** Shown curve ids hidden by their swatch. */
  readonly hidden: ReadonlySet<string>;
  /** The row id the set was computed for (null: none picked). */
  readonly pickId: string | null;
  /** Every curve id the set's scope held at the last update (a curve not in it is new). */
  readonly known: ReadonlySet<string>;
};

/** The curves the set draws from: the picked row's number curves, else every number curve. */
function scopeCurveIds(input: ShownCurvesInput): CurveId[] {
  const { asset, pickedRow } = input;
  if (!pickedRow) return numberCurveIds(asset);
  const seen = new Set<string>();
  const out: CurveId[] = [];
  for (const k of pickedRow.keys) {
    if (k.kind !== 'key') continue;
    const id = { trackId: k.trackId, curve: k.curve };
    const key = curveIdKey(id);
    if (seen.has(key)) continue;
    seen.add(key);
    if (isNumberCurveId(asset, id)) out.push(id);
  }
  return out;
}

/**
 * The shown set: recomputed when entering Curves (`entering`), on the first call and when the
 * picked row changes. Otherwise it stays as it is, except that it follows the document (RC2 M4):
 * shown curves that no longer exist drop, and curves new to the scope (the picked row, or every
 * number curve when none is picked) are added. `prev` itself when nothing changes. Hidden ids that
 * are still shown stay hidden.
 */
export function updateCurvesSession(
  prev: CurvesSession | null,
  input: ShownCurvesInput,
  entering: boolean,
): CurvesSession {
  const pickId = input.pickedRow?.id ?? null;
  const scope = scopeCurveIds(input);
  if (!prev || entering || prev.pickId !== pickId) {
    const shown = toShownCurves(shownCurveIds(input), input.asset);
    const ids = new Set(shown.map((c) => c.id));
    const hidden = new Set([...(prev?.hidden ?? [])].filter((h) => ids.has(h)));
    return { shown, hidden, pickId, known: new Set(scope.map(curveIdKey)) };
  }
  const kept = prev.shown.filter((c) => isNumberCurveId(input.asset, c));
  const added = scope.filter((c) => !prev.known.has(curveIdKey(c)));
  const room = MAX_SHOWN_CURVES - kept.length;
  const next = [...kept, ...added.slice(0, Math.max(0, room))];
  const known = new Set(scope.map(curveIdKey));
  const same =
    next.length === prev.shown.length &&
    next.every((c, i) => curveIdKey(c) === prev.shown[i]!.id) &&
    known.size === prev.known.size &&
    [...known].every((k) => prev.known.has(k));
  if (same) return prev;
  const shown = toShownCurves(next, input.asset);
  const ids = new Set(shown.map((c) => c.id));
  const hidden = new Set([...prev.hidden].filter((h) => ids.has(h)));
  return { shown, hidden, pickId, known };
}

/** Click on a swatch: hide / show one shown curve. */
export function toggleCurveHidden(s: CurvesSession, id: string): CurvesSession {
  if (!s.shown.some((c) => c.id === id)) return s;
  const hidden = new Set(s.hidden);
  if (!hidden.delete(id)) hidden.add(id);
  return { ...s, hidden };
}

/** The shown curves not hidden, in draw order (the last one is drawn on top). */
export const visibleCurves = (s: CurvesSession): ShownCurve[] =>
  s.shown.filter((c) => !s.hidden.has(c.id));

// ---- framing (0033 D9) -------------------------------------------------------------------------

export const FRAME_PADDING = 0.08;
/** A framed time span is at least this many display frames. */
export const MIN_FRAME_SPAN_FRAMES = 10;
/** A framed value span is at least this (a flat curve or a single key). */
export const MIN_FRAME_SPAN_VALUE = 1;

export type FrameCurvesInput = {
  asset: TimelineAsset;
  /** The curves to frame (A, or F without a selection). */
  curves: readonly CurveId[];
  /** F: the selected keys (when any resolves, only they are framed). */
  keys?: readonly KeyRef[];
  widthPx: number;
  heightPx: number;
  padding?: number;
};

type Extent = { t0: number; t1: number; v0: number; v1: number };

function grow(e: Extent, t: number, v: number): void {
  if (t < e.t0) e.t0 = t;
  if (t > e.t1) e.t1 = t;
  if (v < e.v0) e.v0 = v;
  if (v > e.v1) e.v1 = v;
}

/**
 * The scale showing the selected keys (F) or every key and drawn sample of the curves (A / F
 * without a selection) with `padding` of the span on each side. The time part never starts
 * below frame 0 (TP1) and keeps the zoom limits; null when there is nothing to frame.
 */
export function frameCurves(input: FrameCurvesInput): CurvesScale | null {
  const { asset, widthPx, heightPx } = input;
  const tpf = assetTicksPerFrame(asset);
  if (tpf === undefined || widthPx <= 0 || heightPx <= 0) return null;
  const pad = input.padding ?? FRAME_PADDING;
  const e: Extent = { t0: Infinity, t1: -Infinity, v0: Infinity, v1: -Infinity };

  for (const r of input.keys ?? []) {
    const found = resolveKeyRef(asset, r);
    if (!found) continue;
    const k = found.clip.curves![found.curveIndex]!.keys[found.keyIndex]!;
    if (typeof k.value === 'number')
      grow(e, found.clip.start + timelineTicksOf(found.clip, k.tick), k.value);
  }
  if (e.t0 === Infinity) {
    for (const id of input.curves)
      for (const inst of curveInstances(asset, id)) {
        if (!isNumberCurve(inst.curve)) continue;
        // LS2b: the first cycle's keys (later cycles repeat their values)
        const keys = inst.keys.filter((k) => isFirstCycleKey(inst, k.tick));
        if (keys.length === 0) continue;
        const from = keys[0]!.tick;
        const to = keys[keys.length - 1]!.tick;
        const path = curvePath(instanceCurve(asset, inst), {
          fromTick: from,
          toTick: to,
          ticksPerPixel: Math.max(1e-9, (to - from) / widthPx),
        });
        for (let i = 0; i < path.ticks.length; i++) {
          const u = path.ticks[i]!;
          if (u >= from && u <= to) grow(e, keyTickOf(inst, u), path.values[i]!);
        }
        for (const k of keys) grow(e, keyTickOf(inst, k.tick), k.value as number);
      }
  }
  if (e.t0 === Infinity) return null;

  const minT = MIN_FRAME_SPAN_FRAMES * tpf;
  let tSpan = e.t1 - e.t0;
  const tMid = (e.t0 + e.t1) / 2;
  if (tSpan < minT) tSpan = minT;
  const ppfMax = MAX_PX_PER_FRAME / tpf;
  const ppfMin = MIN_PX_PER_FRAME / tpf;
  const pxPerTick = Math.min(ppfMax, Math.max(ppfMin, widthPx / (tSpan * (1 + 2 * pad))));
  let originTick = tMid - widthPx / pxPerTick / 2;
  if (originTick < 0) originTick = 0;

  let vSpan = e.v1 - e.v0;
  if (!(vSpan > 0)) vSpan = Math.max(MIN_FRAME_SPAN_VALUE, Math.abs(e.v0) * 0.2);
  const vMid = (e.v0 + e.v1) / 2;
  const pxPerValue = heightPx / (vSpan * (1 + 2 * pad));
  const valueTop = vMid + heightPx / pxPerValue / 2;
  return { originTick, pxPerTick, valueTop, pxPerValue };
}

/** Key refs as ids (for set lookups). */
export const keyRefIds = (refs: readonly KeyRef[]): Set<string> => new Set(refs.map(keyRefId));
