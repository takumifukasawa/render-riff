// Renderer entry for both app windows (T411): `?role=output` boots the engine side (render host,
// Engine, capture, MIDI, compiler client) and draws the output; anything else is the editor
// (code, HUD, operator panel: protocol messages only). Each role is its own chunk, so the editor
// never loads the GPU code and the output never loads CodeMirror (host/window-split.test.ts).
import './index.css';
import { ROLE_TITLE, roleFromSearch } from '../../shared/app-windows';
import { titleBarFromSearch } from '../../shared/title-bar';
import { logPreloadStatus } from './preload-check';
import { kitGalleryRequested } from './kit/gallery-flag';

const role = roleFromSearch(location.search);
document.title = ROLE_TITLE[role];
document.documentElement.dataset['role'] = role;
// U11: the editor's title bar merged into the header (the system buttons' side, or 'none')
document.documentElement.dataset['titlebar'] = titleBarFromSearch(location.search);
logPreloadStatus();
// Build-time switch: the soak probes (P01, live/soak-probes.ts) are only reachable through this
// dynamic import, so a production build contains none of them. They go in before the window's
// entry so its timers, GPU objects and React commits are counted from the start.
const TEST_HOOKS =
  import.meta.env.VITE_RENDER_RIFF_TEST_HOOKS === '1' ||
  import.meta.env.VITE_RENDER_RIFF_SELFTEST === '1';
// UI01: the kit gallery (dev / e2e builds with `?kit=1` only) replaces the page; no engine, no editor
const gallery = kitGalleryRequested(location.search);
// SPIKE SV01 (dev / e2e builds with VITE_SPIKE_ONEENGINE=1 only): the one-engine-several-views
// experiment replaces the app in both windows (docs/references/one-engine-views-spike.md).
const spikeSv01 = import.meta.env.VITE_SPIKE_ONEENGINE === '1';
const probes =
  TEST_HOOKS && !gallery && !spikeSv01
    ? import('./live/soak-probes').then((m) => m.installSoakProbes())
    : Promise.resolve();
// SPIKE SB01 (dev / e2e builds with VITE_SPIKE_SCRIPTS=1 only): project scripts loaded into the
// output window over the main process's scheme, next to the normal output page
// (docs/references/scripts-loading-spike.md).
if (import.meta.env.VITE_SPIKE_SCRIPTS === '1' && role === 'output')
  void import('./spike/sb01-scripts').then((m) => m.startSb01Spike());
// Module-level, called once: not inside a React effect (StrictMode would double-init).
if (spikeSv01) void import('./spike/sv01').then((m) => m.startSv01Spike(role));
else
  void probes.then(() =>
    gallery
      ? import('./design-ref/design-ref-main')
      : role === 'output'
        ? import('./output-main')
        : import('./editor-main'),
  );
