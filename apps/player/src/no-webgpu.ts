/**
 * F6-12: also used when the adapter is too small for `export.json` `limits` (the message names the
 * limit; the fallback media is shown the same way).
 * Q-F64 (a): a viewer without WebGPU gets a plain message naming the requirement and, under it,
 * the user's `fallback.(mp4|webm|png|jpg)` when the export folder has one (F6-10).
 */
import { createFallbackElement, chooseFallback } from './fallback-media';
import { folderUrl } from './export-folder';
import { failureMessage, type PlayerFailure } from './failures';
import type { StatusView } from './status-view';

export function showNoWebGpu(
  view: StatusView,
  f: PlayerFailure & { kind: 'no-webgpu' | 'no-adapter' | 'limits' },
  fallback?: { name: string | null; base: string; root: HTMLElement },
): void {
  view.fatal(failureMessage(f).text);
  const media = chooseFallback(fallback?.name);
  if (!fallback || !media) return;
  const box = fallback.root.querySelector('.rr-player-fatal');
  const el = createFallbackElement(
    fallback.root.ownerDocument,
    media,
    folderUrl(fallback.base, media.path),
  );
  (box ?? fallback.root).appendChild(el);
}
