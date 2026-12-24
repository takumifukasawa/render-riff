/**
 * F6-6: the player page's entry. The exported folder is the page's own. Dev server only:
 * `?export=<folder>/` picks another one, `?record=1` compiles with the Node compiler
 * (vite.config.ts) instead of the table, and `window.__player.saveTable()` writes what was compiled
 * as the fixture's `shaders.json` (the dev stand-in for the exporter, F6-8).
 */
import { bootPlayer, type BootPlayerOptions } from './boot';
import { exportBase } from './export-folder';

const params = new URLSearchParams(location.search);
const root = document.getElementById('player') ?? document.body;
const opts: BootPlayerOptions = { root, base: exportBase(params, import.meta.env.DEV) };
if (import.meta.env.DEV && params.get('record') === '1') {
  const { devRecordCompiler, devRecordSketch } = await import('./dev-record');
  opts.compiler = () => devRecordCompiler();
  opts.sketch = devRecordSketch;
}
const boot = bootPlayer(opts);
if (import.meta.env.DEV)
  Object.assign(window, {
    __player: {
      boot,
      saveTable: () => fetch('/__dev/save', { method: 'POST' }).then((r) => r.text()),
    },
  });
