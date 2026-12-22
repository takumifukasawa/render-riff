/**
 * F6-10 (Q-F64 (a)): what the no-WebGPU page shows under the message: the user's
 * `fallback.(mp4|webm|png|jpg)` named in `export.json`. Same-origin only (the page CSP allows
 * `img-src` / `media-src` 'self'); a name that is not exactly one of the four is ignored.
 */
export type FallbackMedia = { kind: 'video' | 'image'; path: string };

const RE = /^fallback\.(mp4|webm|png|jpg)$/;

export function chooseFallback(name: unknown): FallbackMedia | null {
  if (typeof name !== 'string') return null;
  const m = RE.exec(name);
  if (!m) return null;
  return { kind: m[1] === 'mp4' || m[1] === 'webm' ? 'video' : 'image', path: name };
}

/** The element for `media` at `url` (video: muted, loop, playsinline, autoplay; image: img). */
export function createFallbackElement(
  doc: Document,
  media: FallbackMedia,
  url: string,
): HTMLElement {
  if (media.kind === 'image') {
    const img = doc.createElement('img');
    img.className = 'rr-player-fallback';
    img.src = url;
    img.alt = '';
    return img;
  }
  const v = doc.createElement('video');
  v.className = 'rr-player-fallback';
  v.src = url;
  v.muted = true;
  v.loop = true;
  v.autoplay = true;
  v.playsInline = true;
  v.setAttribute('muted', '');
  v.setAttribute('playsinline', '');
  return v;
}
