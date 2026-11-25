/** Shape of `window.api` exposed by the preload script. Later tasks extend it. */
export interface PreloadApi {
  versions: { electron: string; chrome: string };
}
