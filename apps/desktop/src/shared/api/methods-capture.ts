/**
 * The capture method of the external API (AI04, decision 0021 B "Ordering" / C): a PNG of the
 * engine's frame (`game`: the output's game view; `scene`: the Scene view tab's frame) or of the
 * editor window (`editorWindow`: `webContents.capturePage`, the UI included).
 *
 * Routing: `capture` is a `main` method (main writes the PNG under `<os temp>/render-riff/
 * captures/` and owns `capturePage`); the engine frames come from the output through the internal
 * `capture.frame` (not in the catalogue). Pure TS: no Node, no DOM.
 */
import type { ApiMethodSpec } from './protocol';

export type CaptureTarget = 'game' | 'scene' | 'editorWindow';

export type CaptureParams = {
  target: CaptureTarget;
  /** Output pixel size; one of them alone keeps the frame's aspect. Default: the frame's size. */
  width?: number;
  height?: number;
  /**
   * Wait until the output has rendered at least one frame after applying this scene revision
   * (`scene.apply`'s `seq`) before reading back. Times out with code `timeout`.
   */
  afterSeq?: number;
  /** Also return the PNG as base64 (`png`). */
  inline?: boolean;
};

export type CaptureResult = {
  /** Absolute path of the PNG (the folder keeps the newest `CAPTURE_KEEP` files). */
  path: string;
  width: number;
  height: number;
  /**
   * The scene revision the output had applied when the frame was taken (null: none yet, or an
   * `editorWindow` capture without `afterSeq`).
   */
  seq: number | null;
  /** Base64 PNG, only with `inline: true`. */
  png?: string;
};

/** Internal output method behind `capture` (game / scene). */
export const CAPTURE_INTERNAL = { frame: 'capture.frame' } as const;

export type CaptureFrameParams = {
  target: 'game' | 'scene';
  width?: number;
  height?: number;
  afterSeq?: number;
  /** false: only wait for the frame (editorWindow + afterSeq), no readback. */
  pixels: boolean;
  /** How long the output waits for a fitting frame (code `timeout` after that). */
  waitMs: number;
};

export type CaptureFrameResult = {
  width: number;
  height: number;
  seq: number | null;
  /** RGBA8, row-major, top row first (null when `pixels` was false). */
  rgba: Uint8Array | null;
};

/** The output's wait for a frame (afterSeq, or the next frame of that view). */
export const CAPTURE_WAIT_MS = 8_000;
/** Largest side of a capture (also the cap of width / height). */
export const CAPTURE_MAX_SIDE = 8192;
/** PNGs kept in the captures folder (the oldest are removed). */
export const CAPTURE_KEEP = 50;

export const CAPTURE_API_METHODS: readonly ApiMethodSpec[] = [
  {
    name: 'capture',
    target: 'main',
    traits: { access: 'read' },
    summary:
      'PNG of the game view, the Scene view tab (refused with disabled when it is not open) or the editor window, written under <temp>/render-riff/captures/; afterSeq waits for a frame drawn after that scene revision.',
    params: {
      type: 'object',
      required: ['target'],
      properties: {
        target: { enum: ['game', 'scene', 'editorWindow'] },
        width: { type: 'integer', minimum: 1, maximum: CAPTURE_MAX_SIDE },
        height: { type: 'integer', minimum: 1, maximum: CAPTURE_MAX_SIDE },
        afterSeq: { type: 'integer', minimum: 0 },
        inline: { type: 'boolean' },
      },
      additionalProperties: false,
    },
    result: {
      type: 'object',
      required: ['path', 'width', 'height', 'seq'],
      properties: {
        path: { type: 'string' },
        width: { type: 'integer' },
        height: { type: 'integer' },
        seq: { type: ['integer', 'null'] },
        png: { type: 'string', contentEncoding: 'base64' },
      },
    },
    resultKind: 'image',
    timeoutMs: CAPTURE_WAIT_MS + 12_000,
  },
];
