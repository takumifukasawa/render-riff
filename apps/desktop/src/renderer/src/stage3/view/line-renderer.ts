/**
 * Anti-aliased line renderer (SV02b, decision 0018 addendum "SV02 look and rollout", SV02-Q1):
 * world-space segments drawn as screen-space quads of a constant width in CSS px (about 1.5),
 * with an anti-aliased edge, colour + alpha, an optional dash (CSS px, screen space) and either
 * depth-tested against the view's depth (hidden behind real geometry) or always on top.
 *
 * The quads are expanded on the CPU each frame with the camera about to be used (a few hundred
 * segments: grid, axes, helpers), so the expansion is plain, unit-tested math; the shader only
 * computes the coverage. Each segment is clipped at the near plane (WebGPU clip z >= 0) first, so
 * a segment that passes behind the camera never flips across the picture.
 *
 * Vertex layout (LINE_QUAD_FLOATS floats): clip position (x y z w), colour (sRGB r g b, opacity),
 * shape (across px, along px, length px, half width px), dash (on px, period px (0 = solid),
 * alpha scale (thin lines), 0). Pixels are render (target) pixels.
 *
 * New code, not a port (PaleGL has no thick-line renderer). Plain data + functions.
 */

export type LineV3 = readonly [number, number, number];
export type LineRgba = readonly [number, number, number, number];

/** One segment to draw. */
export type LineSegment = {
  a: LineV3;
  b: LineV3;
  /** sRGB-authored colour (0..1) and opacity. */
  color: LineRgba;
  /** Width in CSS px (default LINE_DEFAULT_WIDTH_PX). */
  widthPx?: number;
  /** Dash on / off lengths in CSS px (null / absent: solid). */
  dash?: { on: number; off: number } | null;
  /** True: hidden behind real geometry (depth-tested, no write). False: always drawn. */
  depthTest: boolean;
  /** An open arrow head at `b` (screen space). */
  arrow?: boolean;
};

/** The camera and target the quads are expanded for. */
export type LineView = {
  /** Column-major world -> clip (WebGPU: depth 0..1). */
  viewProj: ArrayLike<number>;
  /** Render target size in pixels. */
  width: number;
  height: number;
  /** Render pixels per CSS px of the picture the user sees. */
  pxPerCss: number;
};

export const LINE_DEFAULT_WIDTH_PX = 1.5;
export const LINE_QUAD_FLOATS = 16;
export const LINE_QUAD_VERTICES = 6;
/** The anti-aliasing margin around a quad (render px). */
export const LINE_AA_PX = 1;
/** The arrow head (CSS px): length along the line, half width. */
export const LINE_ARROW = { headPx: 10, halfPx: 5 } as const;

export type ExpandedLines = {
  data: Float32Array<ArrayBuffer>;
  /** Vertices of the depth-tested segments (drawn first, from vertex 0). */
  tested: number;
  /** Vertices of the always-on-top segments (from vertex `tested`). */
  always: number;
};

type ClipP = [number, number, number, number];
/** A projected end: screen px (y down) + clip z / w. */
type ScreenP = { x: number; y: number; z: number; w: number };

function toClip(m: ArrayLike<number>, p: LineV3): ClipP {
  const [x, y, z] = p;
  return [
    m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
    m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
    m[2]! * x + m[6]! * y + m[10]! * z + m[14]!,
    m[3]! * x + m[7]! * y + m[11]! * z + m[15]!,
  ];
}

/** Below this clip w an end counts as behind the camera even when z says otherwise. */
const MIN_W = 1e-6;

/**
 * The segment clipped to the near plane (clip z >= 0 and w > 0), or null when wholly behind.
 */
export function clipSegmentNear(ca: ClipP, cb: ClipP): [ClipP, ClipP] | null {
  const inA = ca[2] >= 0 && ca[3] > MIN_W;
  const inB = cb[2] >= 0 && cb[3] > MIN_W;
  if (!inA && !inB) return null;
  if (inA && inB) return [ca, cb];
  // the plane z = 0 (WebGPU near); t from the outside end towards the inside one
  const lerp = (p: ClipP, q: ClipP): ClipP => {
    const t = (0 - p[2]) / (q[2] - p[2]);
    const r = p.map((v, i) => v + (q[i]! - v) * t) as ClipP;
    r[2] = 0;
    return r;
  };
  const a = inA ? ca : lerp(ca, cb);
  const b = inB ? cb : lerp(cb, ca);
  if (!(a[3] > MIN_W) || !(b[3] > MIN_W)) return null;
  return [a, b];
}

function toScreen(c: ClipP, v: LineView): ScreenP {
  return {
    x: ((c[0] / c[3] + 1) / 2) * v.width,
    y: ((1 - c[1] / c[3]) / 2) * v.height,
    z: c[2],
    w: c[3],
  };
}

type Style = {
  color: LineRgba;
  /** Half width (render px, >= 0.5). */
  hw: number;
  /** <= 1: the opacity of a line thinner than one render pixel. */
  alphaScale: number;
  dashOn: number;
  dashPeriod: number;
};

function styleOf(s: LineSegment, v: LineView): Style {
  const w = (s.widthPx ?? LINE_DEFAULT_WIDTH_PX) * v.pxPerCss;
  const dash = s.dash && s.dash.on > 0 && s.dash.off > 0 ? s.dash : null;
  return {
    color: s.color,
    hw: Math.max(w, 1) / 2,
    alphaScale: Math.min(Math.max(w, 0), 1),
    dashOn: dash ? dash.on * v.pxPerCss : 0,
    dashPeriod: dash ? (dash.on + dash.off) * v.pxPerCss : 0,
  };
}

type Sink = { data: Float32Array<ArrayBuffer>; at: number };

function ensure(sink: Sink, floats: number): void {
  if (sink.at + floats <= sink.data.length) return;
  let n = Math.max(1024, sink.data.length);
  while (n < sink.at + floats) n *= 2;
  const next = new Float32Array(n);
  next.set(sink.data.subarray(0, sink.at));
  sink.data = next;
}

/** One quad (2 triangles) from screen end `a` to `b`. Returns the vertex count (6). */
function emitQuad(sink: Sink, a: ScreenP, b: ScreenP, st: Style, v: LineView): number {
  let dx = b.x - a.x;
  let dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len > 1e-6) {
    dx /= len;
    dy /= len;
  } else {
    dx = 1;
    dy = 0;
  }
  const nx = -dy;
  const ny = dx;
  const he = st.hw + LINE_AA_PX; // half extent across
  const ext = st.hw + LINE_AA_PX; // past each end (square cap + AA)
  const corner = (p: ScreenP, along: number, side: number) => {
    const ox = dx * (along < 0 ? -ext : along > 0 ? ext : 0) + nx * he * side;
    const oy = dy * (along < 0 ? -ext : along > 0 ? ext : 0) + ny * he * side;
    // px offset -> clip offset at this end's w (y down on screen = -y in ndc)
    const sx = p.x + ox;
    const sy = p.y + oy;
    return {
      x: ((sx / v.width) * 2 - 1) * p.w,
      y: (1 - (sy / v.height) * 2) * p.w,
      z: p.z,
      w: p.w,
      across: he * side,
      along: along < 0 ? -ext : len + ext,
    };
  };
  const a0 = corner(a, -1, -1);
  const a1 = corner(a, -1, 1);
  const b0 = corner(b, 1, -1);
  const b1 = corner(b, 1, 1);
  ensure(sink, LINE_QUAD_VERTICES * LINE_QUAD_FLOATS);
  for (const c of [a0, b0, b1, a0, b1, a1]) {
    const d = sink.data;
    let k = sink.at;
    d[k++] = c.x;
    d[k++] = c.y;
    d[k++] = c.z;
    d[k++] = c.w;
    d[k++] = st.color[0];
    d[k++] = st.color[1];
    d[k++] = st.color[2];
    d[k++] = st.color[3];
    d[k++] = c.across;
    d[k++] = c.along;
    d[k++] = len;
    d[k++] = st.hw;
    d[k++] = st.dashOn;
    d[k++] = st.dashPeriod;
    d[k++] = st.alphaScale;
    d[k++] = 0;
    sink.at = k;
  }
  return LINE_QUAD_VERTICES;
}

function emitSegment(sink: Sink, s: LineSegment, v: LineView): number {
  const c = clipSegmentNear(toClip(v.viewProj, s.a), toClip(v.viewProj, s.b));
  if (!c) return 0;
  const a = toScreen(c[0], v);
  const b = toScreen(c[1], v);
  const st = styleOf(s, v);
  let n = emitQuad(sink, a, b, st, v);
  if (s.arrow) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len > 1e-3) {
      const ux = dx / len;
      const uy = dy / len;
      const head = Math.min(LINE_ARROW.headPx * v.pxPerCss, len * 0.35);
      const half = head * (LINE_ARROW.halfPx / LINE_ARROW.headPx);
      const solid = { ...st, dashOn: 0, dashPeriod: 0 };
      for (const side of [-1, 1]) {
        const wing: ScreenP = {
          x: b.x - ux * head - uy * half * side,
          y: b.y - uy * head + ux * half * side,
          z: b.z,
          w: b.w,
        };
        n += emitQuad(sink, b, wing, solid, v);
      }
    }
  }
  return n;
}

/**
 * Every segment as screen-space quads for `v`: depth-tested ones first, then the always-on-top
 * ones. `into` is reused when large enough (the returned `data` may be a new, larger array).
 */
export function expandLines(
  segments: readonly LineSegment[],
  v: LineView,
  into?: Float32Array<ArrayBuffer>,
): ExpandedLines {
  const sink: Sink = { data: into ?? new Float32Array(0), at: 0 };
  let tested = 0;
  let always = 0;
  if (v.width < 1 || v.height < 1 || !(v.pxPerCss > 0))
    return { data: sink.data, tested: 0, always: 0 };
  for (const s of segments) if (s.depthTest) tested += emitSegment(sink, s, v);
  for (const s of segments) if (!s.depthTest) always += emitSegment(sink, s, v);
  return { data: sink.data, tested, always };
}

/**
 * Render px per CSS px of the Scene view picture: exact from the editor's viewport (CSS px) when
 * known; else the tab's pixel size (CSS x the editor's dpr, estimated with this page's dpr); else
 * (the scene monitor) the view's scale x dpr.
 */
export function linePxPerCss(o: {
  renderWidth: number;
  viewportCssWidth?: number | null;
  tabPxWidth?: number | null;
  scale: number;
  dpr: number;
}): number {
  const dpr = o.dpr > 0 ? o.dpr : 1;
  if (o.viewportCssWidth && o.viewportCssWidth > 0) return o.renderWidth / o.viewportCssWidth;
  if (o.tabPxWidth && o.tabPxWidth > 0) return (o.renderWidth / o.tabPxWidth) * dpr;
  return (o.scale > 0 ? o.scale : 1) * dpr;
}
