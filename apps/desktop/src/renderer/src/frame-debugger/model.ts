/**
 * Frame Debugger model (D401, editor side): pure functions over a `GraphCapture` (render-graph
 * capture.ts) as it arrives from the output window. No GPU, no DOM: the editor has no device
 * (host/window-split.test.ts), so the HDR preview is decoded and tonemapped here, on the CPU.
 *
 * - Snapshots are rgba16float texels (half floats, tight rows). `texelAt` reads the raw float RGBA
 *   of one texel: values > 1, NaN and Inf are kept as they are (the readout shows them).
 * - G-buffer channels (decision 0011 addendum, gpu-pass gbuffer.ts): Base Color = `gbuffer.albedo`
 *   rgb (rgba8unorm-srgb: read as linear), Normal = oct-decoded `gbuffer.normal.xy`, Roughness /
 *   Metallic = `gbuffer.normal.z` / `.w`, Velocity = `gbuffer.velocity.rg` (uv motion), Depth =
 *   `depth` (depth32float, 0 near .. 1 far, `less`).
 * - Display: `x 2^exposure`, then `clamp` or the simple Reinhard tonemap `c / (1 + c)`, then the
 *   sRGB OETF; NaN / Inf texels are drawn magenta so they are seen on any background.
 */
import type { CapturePass, CaptureSnapshot, GraphCapture } from '@render-riff/render-graph';

/** The name shown for a pass: `Post · scan` for `post:scan` (as the Code tab names its shader). */
export const passLabel = (name: string): string =>
  name.startsWith('post:') ? `Post · ${name.slice('post:'.length)}` : name;

export type Rgba = [number, number, number, number];

export const GBUFFER_CHANNELS = [
  'color',
  'baseColor',
  'normal',
  'roughness',
  'metallic',
  'velocity',
  'depth',
] as const;
export type Channel = (typeof GBUFFER_CHANNELS)[number];

export const CHANNEL_LABELS: Record<Channel, string> = {
  color: 'Colour',
  baseColor: 'Base Color',
  normal: 'Normal',
  roughness: 'Roughness',
  metallic: 'Metallic',
  velocity: 'Velocity',
  depth: 'Depth',
};

/** Snapshot resource of each G-buffer channel (`color` = the pass's main target). */
const CHANNEL_RESOURCE: Record<Exclude<Channel, 'color'>, string> = {
  baseColor: 'gbuffer.albedo',
  normal: 'gbuffer.normal',
  roughness: 'gbuffer.normal',
  metallic: 'gbuffer.normal',
  velocity: 'gbuffer.velocity',
  depth: 'depth',
};

export type Tonemap = 'clamp' | 'reinhard';

export type DisplaySettings = { exposure: number; tonemap: Tonemap };

// ---- numbers ----

/** IEEE 754 binary16 bits -> number (NaN / Inf kept). */
export function halfToFloat(h: number): number {
  const s = h & 0x8000 ? -1 : 1;
  const e = (h >> 10) & 0x1f;
  const m = h & 0x3ff;
  if (e === 0) return s * m * 2 ** -24;
  if (e === 31) return m ? NaN : s * Infinity;
  return s * (1 + m / 1024) * 2 ** (e - 15);
}

/** number -> binary16 bits (round to nearest; tests and fixtures). */
export function floatToHalf(v: number): number {
  if (Number.isNaN(v)) return 0x7e00;
  const s = v < 0 || Object.is(v, -0) ? 0x8000 : 0;
  const a = Math.abs(v);
  if (a === Infinity || a >= 65520) return s | 0x7c00;
  if (a < 2 ** -24 / 2) return s;
  if (a < 2 ** -14) return s | Math.round(a / 2 ** -24);
  let e = Math.floor(Math.log2(a));
  let m = Math.round((a / 2 ** e - 1) * 1024);
  if (m === 1024) {
    m = 0;
    e++;
  }
  return s | ((e + 15) << 10) | m;
}

/** CPU mirror of gpu-pass `octDecode` (the G-buffer's normal encoding). */
export function octDecode(ex: number, ey: number): [number, number, number] {
  const sign = (v: number) => (v >= 0 ? 1 : -1);
  let x = ex;
  let y = ey;
  const z = 1 - Math.abs(x) - Math.abs(y);
  if (z < 0) {
    const nx = (1 - Math.abs(y)) * sign(x);
    y = (1 - Math.abs(x)) * sign(y);
    x = nx;
  }
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}

/** Readout text of one value: "4.000", "NaN", "+Inf" (`bad` = NaN / Inf: shown in red). */
export function formatValue(v: number): { text: string; bad: boolean } {
  if (Number.isNaN(v)) return { text: 'NaN', bad: true };
  if (v === Infinity) return { text: '+Inf', bad: true };
  if (v === -Infinity) return { text: '-Inf', bad: true };
  const a = Math.abs(v);
  const text = a !== 0 && (a < 1e-3 || a >= 1e5) ? v.toExponential(3) : v.toFixed(4);
  return { text, bad: false };
}

// ---- snapshots ----

let halfView = new WeakMap<ArrayBuffer, Uint16Array>();

function halves(s: CaptureSnapshot): Uint16Array {
  let h = halfView.get(s.data);
  if (!h) halfView.set(s.data, (h = new Uint16Array(s.data)));
  return h;
}

/** Test aid: forget cached views. */
export function resetModelCaches(): void {
  halfView = new WeakMap();
}

/** Raw float RGBA of texel (x, y) of a snapshot (null outside). */
export function texelAt(s: CaptureSnapshot, x: number, y: number): Rgba | null {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  if (xi < 0 || yi < 0 || xi >= s.width || yi >= s.height) return null;
  const h = halves(s);
  const i = (yi * s.width + xi) * 4;
  return [
    halfToFloat(h[i]!),
    halfToFloat(h[i + 1]!),
    halfToFloat(h[i + 2]!),
    halfToFloat(h[i + 3]!),
  ];
}

/** A channel's value from the snapshot texel it reads (see top): what the readout shows. */
export function decodeChannel(channel: Channel, t: Rgba): number[] {
  switch (channel) {
    case 'color':
    case 'baseColor':
      return t;
    case 'normal':
      return octDecode(t[0], t[1]);
    case 'roughness':
      return [t[2]];
    case 'metallic':
      return [t[3]];
    case 'velocity':
      return [t[0], t[1]];
    case 'depth':
      return [t[0]];
  }
}

/** The snapshot a channel of a pass shows (null: not captured / not a G-buffer pass). */
export function channelSnapshot(
  c: GraphCapture,
  pass: CapturePass,
  channel: Channel,
): CaptureSnapshot | null {
  const own = pass.snapshots.map((i) => c.snapshots[i]!).filter(Boolean);
  if (channel === 'color') return own[0] ?? null;
  return own.find((s) => s.resource === CHANNEL_RESOURCE[channel]) ?? null;
}

/** The channels a pass offers: colour always, the G-buffer ones for a G-buffer writer. */
export function passChannels(c: GraphCapture, pass: CapturePass): Channel[] {
  return GBUFFER_CHANNELS.filter((ch) => channelSnapshot(c, pass, ch) !== null);
}

const srgbEncode = (v: number) =>
  v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;

const toByte = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));

/** Display value of one linear colour channel. */
export function displayLinear(v: number, d: DisplaySettings): number {
  const x = Math.max(0, v * 2 ** d.exposure);
  const t = d.tonemap === 'reinhard' ? x / (1 + x) : Math.min(1, x);
  return srgbEncode(t);
}

/** Depth range of a depth snapshot (finite texels below the far plane), for its display. */
export function depthRange(s: CaptureSnapshot): { min: number; max: number } {
  const h = halves(s);
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < h.length; i += 4) {
    const d = halfToFloat(h[i]!);
    if (!Number.isFinite(d) || d >= 1) continue;
    if (d < min) min = d;
    if (d > max) max = d;
  }
  return min <= max ? { min, max } : { min: 0, max: 1 };
}

/**
 * RGBA8 pixels of a snapshot for a channel (ImageData order). Colour / Base Color go through the
 * display settings; Normal shows n * 0.5 + 0.5; Roughness / Metallic grey; Velocity rg * 20 + 0.5;
 * Depth near = white .. far = black over the captured range. NaN / Inf = magenta.
 */
export function renderChannel(
  s: CaptureSnapshot,
  channel: Channel,
  d: DisplaySettings,
  out: Uint8ClampedArray = new Uint8ClampedArray(s.width * s.height * 4),
): Uint8ClampedArray {
  const h = halves(s);
  const range = channel === 'depth' ? depthRange(s) : null;
  const span = range ? Math.max(1e-6, range.max - range.min) : 1;
  for (let p = 0, i = 0; p < s.width * s.height; p++, i += 4) {
    const r = halfToFloat(h[i]!);
    const g = halfToFloat(h[i + 1]!);
    const b = halfToFloat(h[i + 2]!);
    const a = halfToFloat(h[i + 3]!);
    let rgb: [number, number, number];
    const bad = !Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b);
    if (bad) rgb = [1, 0, 1];
    else if (channel === 'color' || channel === 'baseColor')
      rgb = [displayLinear(r, d), displayLinear(g, d), displayLinear(b, d)];
    else if (channel === 'normal') {
      const n = octDecode(r, g);
      rgb = [n[0] * 0.5 + 0.5, n[1] * 0.5 + 0.5, n[2] * 0.5 + 0.5];
    } else if (channel === 'roughness') rgb = [b, b, b];
    else if (channel === 'metallic') rgb = [a, a, a];
    else if (channel === 'velocity') rgb = [r * 20 + 0.5, g * 20 + 0.5, 0.5];
    else {
      const v = r >= 1 ? 0 : 1 - (r - range!.min) / span;
      rgb = [v, v, v];
    }
    out[i] = toByte(rgb[0]);
    out[i + 1] = toByte(rgb[1]);
    out[i + 2] = toByte(rgb[2]);
    out[i + 3] = 255;
  }
  return out;
}

// ---- pass list ----

/** The pass list grouped by queue, in capture order (a queue may appear once per run). */
export function groupByQueue(c: GraphCapture): Array<{ queue: string; passes: CapturePass[] }> {
  const out: Array<{ queue: string; passes: CapturePass[] }> = [];
  for (const p of c.passes) {
    const last = out[out.length - 1];
    if (last && last.queue === p.queue) last.passes.push(p);
    else out.push({ queue: p.queue, passes: [p] });
  }
  return out;
}

/** Short counter text of a pass ("3 draws, 120 inst, 1 dispatch"). */
export function countersText(p: CapturePass): string {
  const c = p.counters;
  const draws = c.draws + c.drawsIndexed + c.drawsIndirect;
  const parts: string[] = [];
  if (draws) parts.push(`${draws} draw${draws === 1 ? '' : 's'}`);
  if (c.instances) parts.push(`${c.instances} inst`);
  const disp = c.dispatches + c.dispatchesIndirect;
  if (disp) parts.push(`${disp} dispatch${disp === 1 ? '' : 'es'}`);
  if (c.bundles) parts.push(`${c.bundles} bundle${c.bundles === 1 ? '' : 's'}`);
  if (c.copies) parts.push(`${c.copies} cop${c.copies === 1 ? 'y' : 'ies'}`);
  return parts.join(', ') || 'no draws';
}

/** "1920x1080 rgba16float" of a resource. */
export function resourceText(r: CapturePass['reads'][number]): string {
  if (r.kind === 'buffer') return `buffer ${r.size ?? '?'} B`;
  const size = r.width && r.height ? `${r.width}x${r.height}` : '';
  const mips = r.mips && r.mips > 1 ? ` ${r.mips} mips` : '';
  return [size, r.format ?? '', r.external ? 'external' : ''].filter(Boolean).join(' ') + mips;
}

/** Snapshot pixel of a pointer position over an element showing the snapshot scaled to `rect`. */
export function pixelOf(
  s: Pick<CaptureSnapshot, 'width' | 'height'>,
  rect: { left: number; top: number; width: number; height: number },
  clientX: number,
  clientY: number,
): { x: number; y: number } | null {
  if (!(rect.width > 0) || !(rect.height > 0)) return null;
  const x = Math.floor(((clientX - rect.left) / rect.width) * s.width);
  const y = Math.floor(((clientY - rect.top) / rect.height) * s.height);
  if (x < 0 || y < 0 || x >= s.width || y >= s.height) return null;
  return { x, y };
}

/** Total snapshot bytes as text ("42.1 MB of 96 MB"). */
export function bytesText(c: GraphCapture): string {
  const mb = (b: number) => `${(b / (1024 * 1024)).toFixed(1)} MB`;
  return `${mb(c.bytes)} of ${mb(c.maxBytes)}`;
}
