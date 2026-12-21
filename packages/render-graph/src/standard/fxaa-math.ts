/**
 * FXAA (fast approximate anti-aliasing) math: the CPU reference and the WGSL generated from the
 * same constants (decision 0011 #16: the GPU pass and the tests share one source).
 *
 * Provenance (T420): written from the algorithm as published in NVIDIA's white paper "Fast
 * Approximate Anti-Aliasing (FXAA)" (Timothy Lottes, 2009) and the FXAA 3.11 quality description:
 * luma contrast early-out, sub-pixel aliasing estimate, edge direction from 3x3 second
 * derivatives, a search along the edge in both directions for its ends, and one shifted bilinear
 * tap. No code from other implementations (catlikecoding, blogs) was copied; the constants are the
 * white paper's published quality-preset numbers.
 *
 * Works on display-referred (sRGB-encoded) colour: the pass encodes each tap before the luma, so
 * the contrast it measures is the perceptual one. Plain functions, no GPU.
 */
import { luma, type Rgb } from './post-math';

/** Skip a pixel whose local luma range is below this fraction of the local maximum. */
export const FXAA_EDGE_THRESHOLD = 0.125;
/** ... or below this absolute value (dark areas). */
export const FXAA_EDGE_THRESHOLD_MIN = 0.0312;
/** Strength of the sub-pixel (thin line / single pixel) blend, 0..1. */
export const FXAA_SUBPIX = 0.75;
/** Step multipliers of the edge search (pixels; the white paper's quality-12 style ramp). */
export const FXAA_SEARCH_STEPS: readonly number[] = [1, 1, 1, 1, 1, 1.5, 2, 2, 2, 2, 4, 8];

/** Colour at a continuous pixel position (pixel `i` has its centre at `i + 0.5`, y down). */
export type FxaaSampler = (x: number, y: number) => Rgb;

const saturate = (x: number) => Math.min(1, Math.max(0, x));

/** Largest and smallest of a list. */
const maxOf = (...v: number[]) => Math.max(...v);
const minOf = (...v: number[]) => Math.min(...v);

/** The FXAA result for pixel (`px`, `py`): the colour `sample` gives, or its edge-shifted tap. */
export function fxaaPixel(sample: FxaaSampler, px: number, py: number): Rgb {
  const cx = px + 0.5;
  const cy = py + 0.5;
  const at = (dx: number, dy: number) => sample(cx + dx, cy + dy);
  const cM = at(0, 0);
  const lM = luma(cM);
  const lN = luma(at(0, -1));
  const lS = luma(at(0, 1));
  const lW = luma(at(-1, 0));
  const lE = luma(at(1, 0));
  const hi = maxOf(lM, lN, lS, lW, lE);
  const range = hi - minOf(lM, lN, lS, lW, lE);
  if (range < Math.max(FXAA_EDGE_THRESHOLD_MIN, hi * FXAA_EDGE_THRESHOLD)) return cM;

  const lNW = luma(at(-1, -1));
  const lNE = luma(at(1, -1));
  const lSW = luma(at(-1, 1));
  const lSE = luma(at(1, 1));

  // sub-pixel aliasing: how far the 3x3 tent average is from the centre, smoothstepped and squared
  const tent = (2 * (lN + lS + lW + lE) + lNW + lNE + lSW + lSE) / 12;
  const sp = saturate(Math.abs(tent - lM) / range);
  const subpix = sp * sp * (3 - 2 * sp) * (sp * sp * (3 - 2 * sp)) * FXAA_SUBPIX;

  // edge direction: a horizontal edge changes luma vertically (second derivative along y)
  const horzMeasure =
    Math.abs(lNW - 2 * lW + lSW) + 2 * Math.abs(lN - 2 * lM + lS) + Math.abs(lNE - 2 * lE + lSE);
  const vertMeasure =
    Math.abs(lNW - 2 * lN + lNE) + 2 * Math.abs(lW - 2 * lM + lE) + Math.abs(lSW - 2 * lS + lSE);
  const horz = horzMeasure >= vertMeasure;

  // the neighbour on the steeper side of the edge decides which way the edge lies
  const lNeg = horz ? lN : lW;
  const lPos = horz ? lS : lE;
  const gNeg = lNeg - lM;
  const gPos = lPos - lM;
  const negSteeper = Math.abs(gNeg) >= Math.abs(gPos);
  const dir = negSteeper ? -1 : 1;
  const localAvg = 0.5 * ((negSteeper ? lNeg : lPos) + lM);
  const gradScaled = 0.25 * Math.max(Math.abs(gNeg), Math.abs(gPos));

  // start on the edge (half a pixel toward the steeper neighbour), walk both ways to its ends
  const ax = horz ? 1 : 0; // along the edge
  const ay = horz ? 0 : 1;
  const bx = cx + (horz ? 0 : 0.5 * dir);
  const by = cy + (horz ? 0.5 * dir : 0);
  let tN = 0;
  let tP = 0;
  let endN = luma(sample(bx, by)) - localAvg;
  let endP = endN;
  let doneN = Math.abs(endN) >= gradScaled;
  let doneP = doneN;
  for (const step of FXAA_SEARCH_STEPS) {
    if (doneN && doneP) break;
    if (!doneN) {
      tN += step;
      endN = luma(sample(bx - ax * tN, by - ay * tN)) - localAvg;
      doneN = Math.abs(endN) >= gradScaled;
    }
    if (!doneP) {
      tP += step;
      endP = luma(sample(bx + ax * tP, by + ay * tP)) - localAvg;
      doneP = Math.abs(endP) >= gradScaled;
    }
  }

  const nearN = tN < tP;
  const nearest = nearN ? tN : tP;
  const span = tN + tP;
  // the edge only bends the pixel when the far end's luma moves the same way as the centre does
  const centreBelow = lM - localAvg < 0;
  const endBelow = (nearN ? endN : endP) < 0;
  const edgeOffset = endBelow !== centreBelow ? 0.5 - nearest / span : 0;
  const offset = Math.max(edgeOffset, subpix);
  return sample(cx + (horz ? 0 : offset * dir), cy + (horz ? offset * dir : 0));
}

/** Bilinear sampler (edge clamped) over a row-major RGB image. */
export function imageSampler(img: readonly Rgb[], w: number, h: number): FxaaSampler {
  const px = (x: number, y: number): Rgb =>
    img[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))]!;
  return (x, y) => {
    const fx = x - 0.5;
    const fy = y - 0.5;
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const tx = fx - x0;
    const ty = fy - y0;
    const a = px(x0, y0);
    const b = px(x0 + 1, y0);
    const c = px(x0, y0 + 1);
    const d = px(x0 + 1, y0 + 1);
    const m = (i: 0 | 1 | 2) =>
      (a[i] * (1 - tx) + b[i] * tx) * (1 - ty) + (c[i] * (1 - tx) + d[i] * tx) * ty;
    return [m(0), m(1), m(2)];
  };
}

/** The WGSL constants block of the pass (same numbers as the CPU reference). */
export const FXAA_CONSTANTS_WGSL = /* wgsl */ `
const FXAA_THRESHOLD: f32 = ${FXAA_EDGE_THRESHOLD};
const FXAA_THRESHOLD_MIN: f32 = ${FXAA_EDGE_THRESHOLD_MIN};
const FXAA_SUBPIX: f32 = ${FXAA_SUBPIX};
const FXAA_STEPS: array<f32, ${FXAA_SEARCH_STEPS.length}> = array<f32, ${FXAA_SEARCH_STEPS.length}>(${FXAA_SEARCH_STEPS.map(
  (s) => `${s}${Number.isInteger(s) ? '.0' : ''}`,
).join(', ')});
`;
