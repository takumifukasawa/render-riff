/**
 * The kit gallery's switch (UI01). Reachable only in `electron-vite dev` or an e2e build
 * (VITE_RENDER_RIFF_TEST_HOOKS), and only with `?kit=1` on the page URL: main appends it to the
 * editor window when `RENDER_RIFF_KIT_GALLERY=1` is set in an unpackaged app; the e2e opens its
 * own page with it. A production build has no flag, so the gallery chunk is never loaded.
 */
const BUILD_ALLOWS = import.meta.env.DEV || import.meta.env.VITE_RENDER_RIFF_TEST_HOOKS === '1';

export const KIT_GALLERY_QUERY = 'kit';

export function kitGalleryRequested(search: string): boolean {
  return BUILD_ALLOWS && new URLSearchParams(search).get(KIT_GALLERY_QUERY) === '1';
}

/** For tests: the same rule with the build switch given. */
export function galleryRule(buildAllows: boolean, search: string): boolean {
  return buildAllows && new URLSearchParams(search).get(KIT_GALLERY_QUERY) === '1';
}
