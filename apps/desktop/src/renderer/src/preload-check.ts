import type { PreloadApi } from '../../shared/preload-api';

declare global {
  interface Window {
    api?: PreloadApi;
  }
}

export function logPreloadStatus(): void {
  const v = window.api?.versions;
  if (v) console.log(`[preload] api present (electron ${v.electron})`);
  else console.error('[preload] window.api missing: preload did not run');
}
