/**
 * 3D LUT support for the grade stage (T409): a small Adobe/Resolve `.cube` parser and the
 * float32 -> float16 upload. Only `LUT_3D_SIZE N` tables with the default 0..1 domain are
 * accepted (`TITLE`, comments and blank lines are skipped); anything else is an error with the
 * line number. Data lines are `r g b`, red fastest, as the format defines.
 */

export interface CubeLut {
  size: number;
  /** size^3 * 3 floats, red fastest. */
  rgb: Float32Array;
}

export const CUBE_MAX_SIZE = 65;

export function parseCube(text: string): CubeLut {
  let size = 0;
  const data: number[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.replace(/#.*/, '').trim();
    if (line === '') continue;
    const at = `.cube line ${i + 1}`;
    const key = /^[A-Za-z][A-Za-z0-9_]*/.exec(line)?.[0];
    if (key) {
      const rest = line.slice(key.length).trim();
      switch (key) {
        case 'TITLE':
          break;
        case 'LUT_3D_SIZE': {
          const n = Number(rest);
          if (!Number.isInteger(n) || n < 2 || n > CUBE_MAX_SIZE)
            throw new Error(`${at}: LUT_3D_SIZE must be an integer 2..${CUBE_MAX_SIZE}`);
          size = n;
          break;
        }
        case 'LUT_1D_SIZE':
          throw new Error(`${at}: 1D LUTs are not supported`);
        case 'DOMAIN_MIN':
        case 'DOMAIN_MAX': {
          const v = rest.split(/\s+/).map(Number);
          const want = key === 'DOMAIN_MIN' ? 0 : 1;
          if (v.length !== 3 || v.some((x) => x !== want))
            throw new Error(`${at}: only the default 0..1 domain is supported`);
          break;
        }
        default:
          throw new Error(`${at}: unknown keyword ${key}`);
      }
      continue;
    }
    const v = line.split(/\s+/).map(Number);
    if (v.length !== 3 || v.some((x) => !Number.isFinite(x)))
      throw new Error(`${at}: expected three numbers`);
    data.push(v[0]!, v[1]!, v[2]!);
  }
  if (size === 0) throw new Error('.cube: LUT_3D_SIZE missing');
  if (data.length !== size * size * size * 3)
    throw new Error(`.cube: expected ${size ** 3} data lines, got ${data.length / 3}`);
  return { size, rgb: Float32Array.from(data) };
}

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);

/** float32 -> float16 bits (round to nearest even; overflow -> Inf, tiny -> 0 / subnormal). */
export function toHalf(x: number): number {
  f32[0] = x;
  const b = u32[0]!;
  const sign = (b >>> 16) & 0x8000;
  const exp = (b >>> 23) & 0xff;
  const man = b & 0x7fffff;
  if (exp === 0xff) return sign | 0x7c00 | (man ? 0x200 : 0);
  const e = exp - 127 + 15;
  if (e >= 0x1f) return sign | 0x7c00;
  let h: number;
  let rest: number;
  let half: number;
  if (e <= 0) {
    if (e < -10) return sign;
    const m = man | 0x800000;
    const shift = 14 - e;
    h = m >> shift;
    rest = m & ((1 << shift) - 1);
    half = 1 << (shift - 1);
  } else {
    h = (e << 10) | (man >> 13);
    rest = man & 0x1fff;
    half = 0x1000;
  }
  if (rest > half || (rest === half && (h & 1) === 1)) h++;
  return sign | h;
}

/** RGBA half-float texels (alpha 1) for a `size^3` rgba16float 3D texture, red fastest. */
export function lutHalfRgba(lut: CubeLut): Uint16Array<ArrayBuffer> {
  const n = lut.size ** 3;
  const out = new Uint16Array(n * 4);
  const one = toHalf(1);
  for (let i = 0; i < n; i++) {
    out[i * 4] = toHalf(lut.rgb[i * 3]!);
    out[i * 4 + 1] = toHalf(lut.rgb[i * 3 + 1]!);
    out[i * 4 + 2] = toHalf(lut.rgb[i * 3 + 2]!);
    out[i * 4 + 3] = one;
  }
  return out;
}

/** The identity table (`size`^3): what the grade samples before a file is loaded. */
export function identityLut(size = 2): CubeLut {
  const rgb = new Float32Array(size ** 3 * 3);
  let i = 0;
  for (let b = 0; b < size; b++)
    for (let g = 0; g < size; g++)
      for (let r = 0; r < size; r++) {
        rgb[i++] = r / (size - 1);
        rgb[i++] = g / (size - 1);
        rgb[i++] = b / (size - 1);
      }
  return { size, rgb };
}
