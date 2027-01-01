/* global console */
// `npm run dev:web` launcher: the app in a browser tab on http://127.0.0.1:<port>/
// (apps/desktop/vite.web.config.ts, docs/web-dev.md).
// It opens a COPY of the project (the editor saves by itself: the original and a running app's
// files are never written), removed at the end. Settings are kept per checkout.
//   npm run dev:web -- [--project DIR] [--port N]      (default: sketches/)
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { createServer } from 'vite';
import { openProjectCopy } from './web-dev-project.mjs';

const { values } = parseArgs({
  options: { port: { type: 'string' }, project: { type: 'string' } },
});
const root = resolve(import.meta.dirname, '..');
const desktop = join(root, 'apps', 'desktop');
const kept = join(root, 'node_modules', '.cache', 'render-riff', 'web-dev');
const KEPT_FILES = ['ui-layout.json', 'play-settings.json', 'projects.json'];
const TRUST = 'script-trust.json';

const run = mkdtempSync(join(tmpdir(), 'rr-web-dev-'));
const userData = join(run, 'user-data');
mkdirSync(userData);
mkdirSync(kept, { recursive: true });
const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
};
const keep = (from, to) => {
  for (const f of KEPT_FILES)
    if (existsSync(join(from, f))) copyFileSync(join(from, f), join(to, f));
};
keep(kept, userData);

/** `userData` of `npm run dev`: a recording cannot be made again, so it is never in the temp folder. */
function recordingsDir() {
  const appData =
    process.platform === 'darwin'
      ? join(homedir(), 'Library', 'Application Support')
      : process.platform === 'win32'
        ? (process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'))
        : (process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'));
  return join(appData, '@render-riff', 'desktop', 'recordings');
}
mkdirSync(recordingsDir(), { recursive: true });
symlinkSync(recordingsDir(), join(userData, 'recordings'), 'junction');

let project = null;
let opened = 0;
/** The scripts' trust answer is about the original folder; the app keys it by the opened one. */
function keepTrust() {
  const answer = project && readJson(join(userData, TRUST)).projects?.[project.copy];
  if (!answer) return;
  const all = readJson(join(kept, TRUST)).projects ?? {};
  const out = { version: 1, projects: { ...all, [project.source]: answer } };
  writeFileSync(join(kept, TRUST), JSON.stringify(out, null, 2));
}
function openProject(folder) {
  keepTrust();
  project?.close();
  project = openProjectCopy(folder, join(run, `project-${++opened}`));
  const answer = readJson(join(kept, TRUST)).projects?.[project.source];
  const projects = answer ? { [project.copy]: answer } : {};
  writeFileSync(join(userData, TRUST), JSON.stringify({ version: 1, projects }));
  process.env.RENDER_RIFF_SKETCH_ROOT = project.copy;
  console.log(`  project: a copy of ${project.source} (edits in the browser are not kept)`);
}

process.env.RENDER_RIFF_WEB_USER_DATA = userData;
// the config's imports have no file extensions, as in the other Vite configs of the repository
process.env.VITE_CONFIG_NATIVE_IGNORE_WARNING = 'true';

// What outlives a restart of the dev server (src/web-dev/launcher.ts reads it).
const launcher = {
  /** The project the app recorded before it "relaunched" (File > Open). */
  openRecorded: () => openProject(readJson(join(userData, 'projects.json')).last),
  original: (abs) => project.original(abs),
  /** Set by the dev server: ends main's side (a running recording is closed first). */
  stop: async () => {},
};
globalThis.__rrWebDev = launcher;

process.on('exit', () => {
  project?.close();
  keep(userData, kept);
  keepTrust();
  rmSync(run, { recursive: true, force: true }); // the recordings' link, not the recordings
});
let ending = false;
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'])
  process.on(sig, () => {
    if (ending) process.exit(1);
    ending = true;
    void launcher.stop().finally(() => process.exit(0));
  });

openProject(resolve(values.project ?? join(root, 'sketches')));
const server = await createServer({
  root: join(desktop, 'src', 'renderer'),
  configFile: join(desktop, 'vite.web.config.ts'),
  ...(values.port ? { server: { port: Number(values.port), strictPort: true } } : {}),
});
await server.listen();
server.printUrls();
