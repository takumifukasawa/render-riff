/**
 * F6-10 (Q-F64 (a)): a viewer without WebGPU gets the player's message plus the media the user put
 * in the export folder as `fallback.mp4|webm|png|jpg`. The export never writes or deletes that
 * file (it is not in `export.json` `files`); it only names it in `export.json` `fallback`.
 */
export const FALLBACK_MEDIA_RE = /^fallback\.(mp4|webm|png|jpg)$/;

/** Preference when several exist: a video over an image, in this order. */
const ORDER = ['fallback.mp4', 'fallback.webm', 'fallback.png', 'fallback.jpg'];

/** The fallback file among the folder's top-level entries, or null. */
export function findFallback(entries: readonly string[]): string | null {
  return ORDER.find((n) => entries.includes(n)) ?? null;
}

/** `entries` without the user's fallback media (a folder holding only those is not "foreign"). */
export const withoutFallback = (entries: readonly string[]): string[] =>
  entries.filter((e) => !FALLBACK_MEDIA_RE.test(e));
