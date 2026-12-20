/**
 * A canvas the host presents into that may live in another document (a monitor window opened
 * with `window.open`, T421): configured on the host device on first use (again after a device
 * change), its pixel size follows its CSS size x its own window's devicePixelRatio, or an
 * explicit size (SC08: the scene view's off-screen canvas, sized by the editor's tab, which is
 * not laid out anywhere). Plain data + functions (no class).
 */
import type { RenderHost } from './render-host';
import { deviceRenderHost, configureCanvasRenderHost } from './render-host';
import type { Size } from './render-resolution';

/** Largest canvas side we configure (the device limit is also applied). */
const MAX_SIDE = 8192;

export interface CanvasTarget {
  readonly canvas: HTMLCanvasElement;
  /** Explicit pixel size, read every frame (null = CSS size x dpr). */
  readonly size: (() => Size) | null;
  device: GPUDevice | null;
  context: GPUCanvasContext | null;
}

export function createCanvasTarget(
  canvas: HTMLCanvasElement,
  size: (() => Size) | null = null,
): CanvasTarget {
  return { canvas, size, device: null, context: null };
}

/** The pixel size `t` gets this frame (clamped to [1, max]). */
export function canvasTargetPixelSize(t: CanvasTarget, max: number): Size {
  const c = t.canvas;
  if (t.size) {
    const s = t.size();
    return canvasPixelSize(s.width, s.height, 1, max);
  }
  const dpr = c.ownerDocument?.defaultView?.devicePixelRatio ?? 1;
  return canvasPixelSize(c.clientWidth, c.clientHeight, dpr, max);
}

/** Canvas pixel size for a CSS size and DPR, clamped to [1, max]. */
export function canvasPixelSize(cssW: number, cssH: number, dpr: number, max: number): Size {
  const clamp = (v: number) => Math.max(1, Math.min(max, Math.round(v)));
  return { width: clamp(cssW * (dpr || 1)), height: clamp(cssH * (dpr || 1)) };
}

/** Resize + (re)configure, then this frame's canvas texture; null without a device. */
export function canvasTargetTexture(t: CanvasTarget, host: RenderHost): GPUTexture | null {
  const device = deviceRenderHost(host);
  if (!device) {
    t.device = null;
    t.context = null;
    return null;
  }
  const c = t.canvas;
  const max = Math.min(MAX_SIDE, device.limits?.maxTextureDimension2D ?? MAX_SIDE);
  const size = canvasTargetPixelSize(t, max);
  if (c.width !== size.width) c.width = size.width;
  if (c.height !== size.height) c.height = size.height;
  if (t.device !== device || !t.context) {
    t.context = configureCanvasRenderHost(host, c).context;
    t.device = device;
  }
  return t.context.getCurrentTexture();
}

export function canvasTargetSize(t: CanvasTarget): Size {
  return { width: t.canvas.width, height: t.canvas.height };
}

export function releaseCanvasTarget(t: CanvasTarget): void {
  try {
    t.context?.unconfigure();
  } catch {
    // the monitor window may already be gone
  }
  t.context = null;
  t.device = null;
}
