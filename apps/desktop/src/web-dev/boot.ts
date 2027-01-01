/**
 * Runs before the renderer's entry in both pages of `npm run dev:web` (vite.web.config.ts puts it
 * in index.html): the app's preload on electron-browser.ts, then the link between the pages.
 */
import './process-shim';
import '../preload/index';
import type { PreloadApi } from '../shared/preload-api';
import { AUDIO_SCHEME } from '../shared/audio-files';
import { startPageLink } from './page-link';
import { schemePath } from './protocol';
import { scriptUrl } from '../shared/scripts';

// the page's process global was for the preload only: libraries tell Node from a browser by it
delete (globalThis as { process?: unknown }).process;

// a browser cannot fetch the app's own scheme: the dev server answers it under a path
const pageFetch = window.fetch.bind(window);
window.fetch = (input, init) =>
  typeof input === 'string' && input.startsWith(`${AUDIO_SCHEME}://`)
    ? pageFetch(schemePath(input), init)
    : pageFetch(input, init);

// `import()` cannot be redirected like fetch: the loader asks the api for the address
const { scripts } = (window as unknown as { api: PreloadApi }).api;
if (scripts) scripts.url = (gen, path) => location.origin + schemePath(scriptUrl(gen, path));

startPageLink();
