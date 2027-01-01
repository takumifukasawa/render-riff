/**
 * Runs before the renderer's entry in both pages of `npm run dev:web` (vite.web.config.ts puts it
 * in index.html): the app's preload on electron-browser.ts, then the link between the pages.
 */
import './process-shim';
import '../preload/index';
import { AUDIO_SCHEME } from '../shared/audio-files';
import { startPageLink } from './page-link';
import { SCHEME_PATH } from './protocol';

// the page's process global was for the preload only: libraries tell Node from a browser by it
delete (globalThis as { process?: unknown }).process;

// a browser cannot fetch the app's own scheme: the dev server answers it under a path
const pageFetch = window.fetch.bind(window);
window.fetch = (input, init) =>
  typeof input === 'string' && input.startsWith(`${AUDIO_SCHEME}://`)
    ? pageFetch(SCHEME_PATH + input.replace('://', '/'), init)
    : pageFetch(input, init);

startPageLink();
