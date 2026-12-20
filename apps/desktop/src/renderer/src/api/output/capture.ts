/**
 * The output window's `capture.frame` (AI04, decision 0021 B "Ordering" / C): read back the game
 * view's or the Scene view tab's frame as RGBA for main's `capture`.
 *
 * Ordering: with `afterSeq`, the frame is the first one whose rendering STARTED after the scene
 * mirror had applied that revision: the mirror applies batches between frames (port messages), so
 * once `appliedSeq() >= afterSeq` is seen (at the call, or right after a frame's submit), the next
 * frame of that view shows it. No `afterSeq` = the next frame of that view.
 *
 * Cost: a capture registers a frame tap only while it is pending (`onFrame` returns the remover);
 * with nothing pending no code runs per frame. Plain data + functions.
 */
import {
  CAPTURE_MAX_SIDE,
  type CaptureFrameParams,
  type CaptureFrameResult,
} from '../../../../shared/api/methods-capture';
import { createApiError } from '../../../../shared/api/protocol';
import { afterSeqState } from '../../../../shared/api/seq';
import { staleSeqError } from './scene';

/** A canvas a frame tap hands over (snapshot it in the same task: it holds that frame). */
export type CaptureCanvas = CanvasImageSource & { width: number; height: number };

export type CaptureViewState = 'open' | 'stage3Closed' | 'tabClosed';

export type OutputCaptureSources = {
  /** The scene revision the output's mirror applied last (null: none yet). */
  appliedSeq: () => number | null;
  /**
   * Call `cb` right after every rendered frame of `target`'s view (in the same task) until the
   * returned remover runs. `canvas` null = this frame has no picture to read.
   */
  onFrame: (target: 'game' | 'scene', cb: (canvas: CaptureCanvas | null) => void) => () => void;
  /** Whether the Scene view tab renders (open tab + the stage-3 view). */
  sceneView: () => CaptureViewState;
  /** Read `canvas` back at `size`; must snapshot it synchronously before its first await. */
  readback: (canvas: CaptureCanvas, size: Size) => Promise<Uint8Array>;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (h: unknown) => void;
};

type Size = { width: number; height: number };

/** The capture size: both given = as given; one = the other from the frame's aspect; none = the frame. */
export function captureSize(frame: Size, width?: number, height?: number): Size {
  const clamp = (v: number) => Math.min(CAPTURE_MAX_SIDE, Math.max(1, Math.round(v)));
  if (width !== undefined && height !== undefined)
    return { width: clamp(width), height: clamp(height) };
  if (width !== undefined)
    return { width: clamp(width), height: clamp((width * frame.height) / frame.width) };
  if (height !== undefined)
    return { width: clamp((height * frame.width) / frame.height), height: clamp(height) };
  return { width: clamp(frame.width), height: clamp(frame.height) };
}

const SCENE_REASON: Record<Exclude<CaptureViewState, 'open'>, string> = {
  tabClosed: 'the Scene view tab is not open (or hidden); show it in the editor first',
  stage3Closed: 'the stage-3 view is closed, so the Scene view tab renders nothing',
};

/**
 * The frame tap of the engine service. R703 (C9): with no service (still starting, or failed) the
 * capture fails now with `noOutput` (data.reason `noEngineService`) instead of waiting `waitMs`.
 */
export function tapCaptureService(
  service: { captureTap: OutputCaptureSources['onFrame'] } | null | undefined,
  target: 'game' | 'scene',
  cb: (canvas: CaptureCanvas | null) => void,
): () => void {
  if (!service)
    throw createApiError('noOutput', 'the engine is not running in the output window yet', {
      reason: 'noEngineService',
    });
  return service.captureTap(target, cb);
}

/** Parse the internal call's params (main already checked the public ones). */
function parse(p: unknown): CaptureFrameParams {
  const r = (p ?? {}) as Partial<CaptureFrameParams>;
  if (r.target !== 'game' && r.target !== 'scene')
    throw createApiError('invalid', 'target must be game or scene', { path: ['target'] });
  return {
    ...r,
    target: r.target,
    pixels: r.pixels !== false,
    waitMs: typeof r.waitMs === 'number' && r.waitMs > 0 ? r.waitMs : 8_000,
  };
}

/**
 * Wait for the fitting frame of the target view and read it back. Rejects with `disabled`
 * (`data.reason` `sceneViewClosed` / `stage3Closed`) for a scene view that does not render, and
 * with `timeout` when no fitting frame came within `waitMs`.
 */
export function captureOutputFrame(
  src: OutputCaptureSources,
  params: unknown,
): Promise<CaptureFrameResult> {
  const p = parse(params);
  if (p.target === 'scene') {
    const st = src.sceneView();
    if (st !== 'open')
      return Promise.reject(
        createApiError('disabled', SCENE_REASON[st], {
          reason: st === 'tabClosed' ? 'sceneViewClosed' : 'stage3Closed',
        }),
      );
  }
  const setT = src.setTimeout ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
  const clearT = src.clearTimeout ?? ((h) => globalThis.clearTimeout(h as number));
  const after = p.afterSeq;
  // R703 (C2): an afterSeq of an older editor session can never be reached: fail at once
  const stale = () => after !== undefined && afterSeqState(after, src.appliedSeq()) === 'stale';
  const applied = () => after === undefined || afterSeqState(after, src.appliedSeq()) === 'ready';
  if (stale()) return Promise.reject(staleSeqError(after!, src.appliedSeq()));
  return new Promise<CaptureFrameResult>((resolve, reject) => {
    // seen applied before the next frame started: that frame shows it
    let armed = applied();
    let done = false;
    const finish = () => {
      done = true;
      off();
      clearT(timer);
    };
    const off = src.onFrame(p.target, (canvas) => {
      if (done) return;
      if (stale()) {
        // the editor reloaded while waiting: its new document restarted the numbering
        finish();
        reject(staleSeqError(after!, src.appliedSeq()));
        return;
      }
      if (!armed) {
        armed = applied(); // applied by now: the NEXT frame of this view started after it
        return;
      }
      if (!canvas || canvas.width < 1 || canvas.height < 1) return;
      finish();
      const seq = src.appliedSeq();
      const size = captureSize(canvas, p.width, p.height);
      if (!p.pixels) {
        resolve({ ...size, seq, rgba: null });
        return;
      }
      src.readback(canvas, size).then(
        (rgba) => resolve({ ...size, seq, rgba }),
        (e: unknown) => reject(createApiError('internal', `frame readback failed: ${String(e)}`)),
      );
    });
    const timer = setT(() => {
      if (done) return;
      finish();
      const seen = src.appliedSeq();
      reject(
        createApiError(
          'timeout',
          after !== undefined && !armed
            ? `the output did not apply scene revision ${after} within ${p.waitMs} ms (applied: ${seen ?? 'none'})`
            : `no ${p.target} frame within ${p.waitMs} ms`,
          { afterSeq: after ?? null, appliedSeq: seen },
        ),
      );
    }, p.waitMs);
  });
}

/**
 * The DOM readback: snapshot `canvas` (synchronously: `createImageBitmap` is called before the
 * first await, in the frame's task), scale it into a 2D canvas, return its RGBA bytes.
 */
export async function readbackCanvas(canvas: CaptureCanvas, size: Size): Promise<Uint8Array> {
  const bitmap = await createImageBitmap(canvas);
  try {
    const c = new OffscreenCanvas(size.width, size.height);
    const g = c.getContext('2d');
    if (!g) throw new Error('no 2d context');
    g.imageSmoothingQuality = 'high';
    g.drawImage(bitmap, 0, 0, size.width, size.height);
    const d = g.getImageData(0, 0, size.width, size.height);
    return new Uint8Array(d.data.buffer, d.data.byteOffset, d.data.byteLength);
  } finally {
    bitmap.close();
  }
}
