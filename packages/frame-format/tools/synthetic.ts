// Synthetic RGB-D frames for the fake sender: a cube moving in front of a slanted back wall,
// seen by a slowly orbiting camera. All sections describe the same scene at the same instant,
// so the receiver can check that RGB / depth / confidence / personMask line up per frame id.
import jpeg from 'jpeg-js';
import {
  ARKIT_CONVENTIONS,
  CLOCK_BASE,
  type FrameMetaInput,
  type SectionInput,
} from '../src/index';

export interface SyntheticOptions {
  rgbWidth?: number;
  rgbHeight?: number;
  depthWidth?: number;
  depthHeight?: number;
  /** JPEG quality 0..1. */
  quality?: number;
  personMask?: boolean;
}

export interface SyntheticFrame {
  meta: FrameMetaInput;
  sections: SectionInput[];
}

/** Cube centre in normalised image coordinates (0..1) and its depth (m) at time t (s). */
export function cubeAt(t: number): { u: number; v: number; half: number; depth: number } {
  return {
    u: 0.5 + 0.3 * Math.cos(t * 1.3),
    v: 0.5 + 0.25 * Math.sin(t * 1.3),
    half: 0.12,
    depth: 1.2 + 0.3 * Math.sin(t * 0.7),
  };
}

const WALL_NEAR = 2.5;
const WALL_FAR = 3.5;

function insideCube(u: number, v: number, c: ReturnType<typeof cubeAt>, aspect: number): boolean {
  return Math.abs(u - c.u) <= c.half / aspect && Math.abs(v - c.v) <= c.half;
}

function encodeRgb(w: number, h: number, t: number, frameId: number, quality: number): Uint8Array {
  const c = cubeAt(t);
  const aspect = w / h;
  const rgba = Buffer.alloc(w * h * 4);
  const hue = (frameId * 7) % 360;
  const [cr, cg, cb] = hsv(hue, 0.8, 1);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = (x + 0.5) / w;
      const v = (y + 0.5) / h;
      const i = (y * w + x) * 4;
      if (insideCube(u, v, c, aspect)) {
        rgba[i] = cr;
        rgba[i + 1] = cg;
        rgba[i + 2] = cb;
      } else {
        const checker = ((Math.floor(u * 8) + Math.floor(v * 6)) & 1) === 0 ? 40 : 0;
        rgba[i] = 30 + checker;
        rgba[i + 1] = 40 + Math.round(u * 120);
        rgba[i + 2] = 60 + Math.round(v * 120);
      }
      rgba[i + 3] = 255;
    }
  }
  const out = jpeg.encode({ data: rgba, width: w, height: h }, Math.round(quality * 100));
  return new Uint8Array(out.data.buffer, out.data.byteOffset, out.data.byteLength);
}

function hsv(h: number, s: number, v: number): [number, number, number] {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return Math.round(255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))));
  };
  return [f(5), f(3), f(1)];
}

export function makeSyntheticFrame(
  frameId: number,
  t: number,
  sentAt: number,
  opts: SyntheticOptions = {},
): SyntheticFrame {
  const rw = opts.rgbWidth ?? 256;
  const rh = opts.rgbHeight ?? 192;
  const dw = opts.depthWidth ?? 256;
  const dh = opts.depthHeight ?? 192;
  const c = cubeAt(t);
  const aspect = dw / dh;
  const depth = new Float32Array(dw * dh);
  const confidence = new Uint8Array(dw * dh);
  const mask = new Uint8Array(dw * dh);
  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      const u = (x + 0.5) / dw;
      const v = (y + 0.5) / dh;
      const i = y * dw + x;
      if (insideCube(u, v, c, aspect)) {
        depth[i] = c.depth;
        confidence[i] = 2;
        mask[i] = 255;
      } else {
        depth[i] = WALL_NEAR + (WALL_FAR - WALL_NEAR) * u;
        confidence[i] = u > 0.9 ? 0 : 1;
      }
    }
  }
  // Camera slowly orbits around the origin (ARKit: column-major camera.transform).
  const a = 0.2 * Math.sin(t * 0.5);
  // prettier-ignore
  const cameraToWorld = [
    Math.cos(a), 0, -Math.sin(a), 0,
    0, 1, 0, 0,
    Math.sin(a), 0, Math.cos(a), 0,
    0.3 * Math.sin(a), 1.4, 0.3 * Math.cos(a), 1,
  ];
  const fx = rw * 0.83;
  const sections: SectionInput[] = [
    {
      name: 'rgb',
      format: 'jpeg',
      width: rw,
      height: rh,
      data: encodeRgb(rw, rh, t, frameId, opts.quality ?? 0.7),
    },
    { name: 'depth', format: 'f32', width: dw, height: dh, data: depth },
    { name: 'confidence', format: 'u8', width: dw, height: dh, data: confidence },
  ];
  if (opts.personMask ?? true) {
    sections.push({ name: 'personMask', format: 'u8', width: dw, height: dh, data: mask });
  }
  return {
    meta: {
      frameId,
      timestamps: { arkit: t, sentAt, clockBase: { ...CLOCK_BASE } },
      intrinsics: { fx, fy: fx, cx: rw / 2, cy: rh / 2, referenceWidth: rw, referenceHeight: rh },
      cameraToWorld,
      conventions: { ...ARKIT_CONVENTIONS },
      trackingState: 'normal',
    },
    sections,
  };
}
