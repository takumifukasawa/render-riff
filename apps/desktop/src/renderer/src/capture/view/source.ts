import { createLiveCaptureSource, windowFramePorts, type CaptureSource } from '../capture-source';

let source: CaptureSource | null = null;

/** One live source per window (the frame port is single-consumer); null without the preload API. */
export function getLiveSource(): CaptureSource | null {
  const api = window.api?.capture;
  if (!api) return null;
  source ??= createLiveCaptureSource(windowFramePorts(api));
  return source;
}
