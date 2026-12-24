/**
 * Main's handler of `capture` (AI04, decision 0021 B "Ordering" / C). `game` / `scene`: the output
 * reads its frame back (internal `capture.frame`, after `afterSeq` when given) and main encodes
 * the RGBA as PNG. `editorWindow`: `capturePage` of the editor window (injected: this module is
 * plain Node, no Electron), after the output drew `afterSeq` when given. Every PNG goes to the
 * capture store (capture-png.ts). Nothing runs per frame here.
 */
import {
  CAPTURE_INTERNAL,
  CAPTURE_MAX_SIDE,
  CAPTURE_WAIT_MS,
  type CaptureFrameParams,
  type CaptureFrameResult,
  type CaptureParams,
  type CaptureResult,
} from '../../shared/api/methods-capture';
import { createApiError } from '../../shared/api/protocol';
import {
  createCaptureStore,
  encodePng,
  pngSize,
  writeCaptureStore,
  type CaptureStore,
} from './capture-png';
import type { ApiRouter } from './app-router';
import { registerMainApiHandler } from 'app-mcp-bridge/host';

export type CaptureHandlerDeps = {
  /**
   * PNG of the editor window, scaled to `size` when given (null: no editor window). Main wires
   * `webContents.capturePage()` (+ `resize`).
   */
  capturePage: (size: { width?: number; height?: number }) => Promise<Uint8Array | null>;
  store?: CaptureStore;
  /** The output's wait for a frame (default CAPTURE_WAIT_MS). */
  waitMs?: number;
  /** How long `capturePage` may take before the call fails with `timeout` (default 10 s). */
  capturePageTimeoutMs?: number;
};

/** `capturePage` can stay pending while the page reloads: bound it. */
async function capturePageBounded(
  deps: CaptureHandlerDeps,
  size: { width?: number; height?: number },
): Promise<Uint8Array | null> {
  const ms = deps.capturePageTimeoutMs ?? 10_000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      deps.capturePage(size),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(createApiError('timeout', `editor window capture took longer than ${ms} ms`)),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const side = (v: unknown, path: string): number | undefined => {
  if (v === undefined) return undefined;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > CAPTURE_MAX_SIDE)
    throw createApiError('invalid', `${path} must be an integer 1..${CAPTURE_MAX_SIDE}`, {
      path: [path],
    });
  return v;
};

/** Shape-check `capture`'s params (code `invalid` + `data.path`). */
export function parseCaptureParams(p: unknown): CaptureParams {
  if (!p || typeof p !== 'object' || Array.isArray(p))
    throw createApiError('invalid', 'params must be an object', { path: [] });
  const r = p as Record<string, unknown>;
  for (const k of Object.keys(r))
    if (!['target', 'width', 'height', 'afterSeq', 'inline'].includes(k))
      throw createApiError('invalid', `unknown param ${k}`, { path: [k] });
  const target = r['target'];
  if (target !== 'game' && target !== 'scene' && target !== 'editorWindow')
    throw createApiError('invalid', 'target must be game, scene or editorWindow', {
      path: ['target'],
    });
  const out: CaptureParams = { target };
  const width = side(r['width'], 'width');
  const height = side(r['height'], 'height');
  if (width !== undefined) out.width = width;
  if (height !== undefined) out.height = height;
  const after = r['afterSeq'];
  if (after !== undefined) {
    if (typeof after !== 'number' || !Number.isInteger(after) || after < 0)
      throw createApiError('invalid', 'afterSeq must be an integer >= 0', { path: ['afterSeq'] });
    out.afterSeq = after;
  }
  if (r['inline'] !== undefined) {
    if (typeof r['inline'] !== 'boolean')
      throw createApiError('invalid', 'inline must be a boolean', { path: ['inline'] });
    out.inline = r['inline'];
  }
  return out;
}

function frameParams(
  p: CaptureParams,
  target: 'game' | 'scene',
  pixels: boolean,
  waitMs: number,
): CaptureFrameParams {
  const f: CaptureFrameParams = { target, pixels, waitMs };
  if (p.width !== undefined) f.width = p.width;
  if (p.height !== undefined) f.height = p.height;
  if (p.afterSeq !== undefined) f.afterSeq = p.afterSeq;
  return f;
}

/** The output's answer as a frame (a malformed one is `internal`). */
function asFrame(v: unknown, pixels: boolean): CaptureFrameResult {
  const f = v as Partial<CaptureFrameResult> | null;
  const ok =
    !!f &&
    Number.isInteger(f.width) &&
    Number.isInteger(f.height) &&
    (f.seq === null || Number.isInteger(f.seq)) &&
    (!pixels || f.rgba instanceof Uint8Array);
  if (!ok) throw createApiError('internal', 'the output answered capture.frame with no frame');
  return f as CaptureFrameResult;
}

export async function runCapture(
  r: ApiRouter,
  deps: CaptureHandlerDeps,
  store: CaptureStore,
  params: unknown,
): Promise<CaptureResult> {
  const p = parseCaptureParams(params);
  const waitMs = deps.waitMs ?? CAPTURE_WAIT_MS;
  // the bridge's own wait covers the output's wait plus the readback
  const callMs = waitMs + 5_000;
  let png: Uint8Array;
  let width: number;
  let height: number;
  let seq: number | null = null;
  if (p.target === 'editorWindow') {
    if (p.afterSeq !== undefined) {
      const f = asFrame(
        await r.callWindow(
          'output',
          CAPTURE_INTERNAL.frame,
          frameParams(p, 'game', false, waitMs),
          callMs,
        ),
        false,
      );
      seq = f.seq;
    }
    const size: { width?: number; height?: number } = {};
    if (p.width !== undefined) size.width = p.width;
    if (p.height !== undefined) size.height = p.height;
    const page = await capturePageBounded(deps, size);
    if (!page) throw createApiError('noEditor', 'no editor window to capture');
    const dims = pngSize(page);
    if (!dims || page.length === 0)
      throw createApiError('internal', 'capturePage returned an empty image');
    png = page;
    ({ width, height } = dims);
  } else {
    const f = asFrame(
      await r.callWindow(
        'output',
        CAPTURE_INTERNAL.frame,
        frameParams(p, p.target, true, waitMs),
        callMs,
      ),
      true,
    );
    png = encodePng(f.rgba!, f.width, f.height);
    ({ width, height } = f);
    seq = f.seq;
  }
  const path = writeCaptureStore(store, png, p.target);
  const out: CaptureResult = { path, width, height, seq };
  if (p.inline)
    out.png = Buffer.from(png.buffer, png.byteOffset, png.byteLength).toString('base64');
  return out;
}

export function registerCaptureHandlers(r: ApiRouter, deps: CaptureHandlerDeps): void {
  const store = deps.store ?? createCaptureStore();
  registerMainApiHandler(r, 'capture', (params) => runCapture(r, deps, store, params));
}
