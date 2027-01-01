/* global console */
// `npm run dev:web` launcher: the app in a browser tab on http://127.0.0.1:<port>/ (vite.web.config.ts).
// It opens a COPY of sketches/ in a temp folder (the editor saves by itself: the repository's files
// and a running app's are never written), removed at the end. The panel layout is kept per checkout.
//   node scripts/web-dev.mjs [--port N]
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { createServer } from 'vite';

const { values } = parseArgs({ options: { port: { type: 'string' } } });
const root = resolve(import.meta.dirname, '..');
const desktop = join(root, 'apps', 'desktop');
const kept = join(root, 'node_modules', '.cache', 'render-riff', 'web-dev');
const LAYOUT = 'ui-layout.json';

const run = mkdtempSync(join(tmpdir(), 'rr-web-dev-'));
const project = join(run, 'sketches');
const userData = join(run, 'user-data');
mkdirSync(userData);
cpSync(join(root, 'sketches'), project, { recursive: true });
if (existsSync(join(kept, LAYOUT))) copyFileSync(join(kept, LAYOUT), join(userData, LAYOUT));
process.env.RENDER_RIFF_SKETCH_ROOT = project;
process.env.RENDER_RIFF_WEB_USER_DATA = userData;

// the config's imports have no file extensions, as in the other Vite configs of the repository
process.env.VITE_CONFIG_NATIVE_IGNORE_WARNING = 'true';

process.on('exit', () => {
  if (existsSync(join(userData, LAYOUT))) {
    mkdirSync(kept, { recursive: true });
    copyFileSync(join(userData, LAYOUT), join(kept, LAYOUT));
  }
  rmSync(run, { recursive: true, force: true });
});
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => process.exit(0));

const server = await createServer({
  root: join(desktop, 'src', 'renderer'),
  configFile: join(desktop, 'vite.web.config.ts'),
  ...(values.port ? { server: { port: Number(values.port), strictPort: true } } : {}),
});
await server.listen();
server.printUrls();
console.log(`  project: a copy of sketches/ in ${project} (edits are not kept)`);
