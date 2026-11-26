import type { CapturedFrame, CaptureSource } from '../capture-source';
import { getCaptureSource } from '../shared-sources';

/** Merge several sources into one (frames keep their own `source` tag). */
export function mergeSources(parts: readonly CaptureSource[]): CaptureSource {
  return {
    kind: parts[0]?.kind ?? 'live',
    onFrame(cb: (f: CapturedFrame) => void) {
      const unsubs = parts.map((p) => p.onFrame(cb));
      return () => unsubs.forEach((u) => u());
    },
    onControl(cb) {
      const unsubs = parts.map((p) => p.onControl(cb));
      return () => unsubs.forEach((u) => u());
    },
    stats() {
      return parts.reduce(
        (a, p) => {
          const s = p.stats();
          return {
            framesDecoded: a.framesDecoded + s.framesDecoded,
            decodeErrors: a.decodeErrors + s.decodeErrors,
          };
        },
        { framesDecoded: 0, decodeErrors: 0 },
      );
    },
    close() {
      // The shared sources are owned by shared-sources; the view never closes them.
    },
  };
}

let merged: CaptureSource | null = null;

/**
 * The debug view's source: live + recorded frames from the window's shared hub (one
 * requestFramePort per window). Null without the preload API.
 */
export function getDebugSource(): CaptureSource | null {
  if (merged) return merged;
  const live = getCaptureSource('live');
  const recorded = getCaptureSource('recorded');
  if (!live || !recorded) return null;
  merged = mergeSources([live, recorded]);
  return merged;
}
