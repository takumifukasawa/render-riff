/* global process, console, document, fetch, createImageBitmap, OffscreenCanvas */
// F6-8 dev check (the e2e is F6-9): write a real export folder with the app's writer
// (apps/desktop/src/main/export/write.ts) and open it as a static site in the INSTALLED Google
// Chrome (Playwright `channel: 'chrome'`, headless; no browser download), under the built page's
// CSP. Steps:
//   1. `vite build` of the player (apps/player/dist);
//   2. a temp project: the default scene (as the app saves it) + the function / effect files and
//      the shader table of the dev record run (node apps/player/run.mjs writes them to
//      node_modules/.cache/render-riff/player-fixture; run it first);
//   3. exportWebPlayer -> $EXPORT_OUT/site (default $TMPDIR/f6-8-export/site);
//   4. a static server on 127.0.0.1 (no dev server, no rewrites), click start, screenshot.
// EXPORT_SITE=<folder> skips 1-3 and opens a folder the app exported (export.run).
// Run under the focus watch:  bash scripts/frontmost-watch.sh -- node apps/player/run-export.mjs
import {
  createReadStream,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, createServer } from 'vite';
import { chromium } from 'playwright';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../..');
const outRoot = process.env.EXPORT_OUT ?? resolve(process.env.TMPDIR ?? '/tmp', 'f6-8-export');
// EXPORT_SITE=<folder>: open a folder the app itself exported (export.run) instead of steps 1-3
const given = process.env.EXPORT_SITE;
let report = { ok: true, size: {}, fit: [], written: { files: 0 } };
let site = given ? resolve(given) : join(outRoot, 'site');
if (given) mkdirSync(outRoot, { recursive: true });
else {
  const recorded = resolve(repo, 'node_modules/.cache/render-riff/player-fixture');
  if (!existsSync(join(recorded, 'shaders.json'))) {
    console.error(`no recorded shader table at ${recorded}: run node apps/player/run.mjs first`);
    process.exit(2);
  }
  rmSync(outRoot, { recursive: true, force: true });
  mkdirSync(outRoot, { recursive: true });

  await build({ configFile: resolve(here, 'vite.config.ts'), logLevel: 'warn' });

  // the app's own modules (TypeScript), loaded through Vite's SSR loader
  const vite = await createServer({
    configFile: false,
    root: repo,
    logLevel: 'warn',
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: 'custom',
  });
  try {
    const load = (p) => vite.ssrLoadModule(resolve(repo, p));
    const { exportWebPlayer } = await load('apps/desktop/src/main/export/write.ts');
    const { nodeExportFs } = await load('apps/desktop/src/main/export/node-fs.ts');
    const { mainSceneRegistry } = await load('apps/desktop/src/main/scene-registry.ts');
    const { exportSettingsOf } = await load(
      'apps/desktop/src/renderer/src/host/engine-service/compile-record.ts',
    );
    const { defaultScene, serializeSceneFile } = await load('packages/scene/src/index.ts');
    const project = join(outRoot, 'project');
    cpSync(recorded, project, { recursive: true });
    rmSync(join(project, 'shaders.json'));
    mkdirSync(join(project, 'scenes'), { recursive: true });
    writeFileSync(join(project, 'scenes/default.scene.json'), serializeSceneFile(defaultScene()));
    const shaders = JSON.parse(readFileSync(join(recorded, 'shaders.json'), 'utf8'));
    report = await exportWebPlayer(
      {
        fs: nodeExportFs,
        projectDir: project,
        userDataDir: join(outRoot, 'user-data'),
        playerDir: join(here, 'dist'),
        registry: mainSceneRegistry,
        functionFiles: async () => ({}),
        modules: () => ({ active: { 'render-riff': [] }, inactive: [] }),
      },
      { scene: 'default', shaders, settings: exportSettingsOf('720p') },
      site,
    );
  } finally {
    await vite.close();
  }
  writeFileSync(join(outRoot, 'report.json'), JSON.stringify(report, null, 2));
  if (!report.written) {
    console.error(`export stopped: ${JSON.stringify(report.problems)}`);
    process.exit(1);
  }
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.glsl': 'text/plain',
  '.cube': 'text/plain',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
};
const requests = [];
const served404 = [];
const server = createHttpServer((req, res) => {
  const path = decodeURIComponent((req.url ?? '/').split('?')[0]);
  const file = resolve(site, `.${path.endsWith('/') ? `${path}index.html` : path}`);
  requests.push(path);
  if (!file.startsWith(`${site}/`) || !existsSync(file) || !statSync(file).isFile()) {
    served404.push(path);
    res.statusCode = 404;
    return void res.end('not found');
  }
  res.setHeader('content-type', TYPES[extname(file)] ?? 'application/octet-stream');
  createReadStream(file).pipe(res);
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const url = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-unsafe-webgpu'],
});
const result = { report: { ok: report.ok, size: report.size, fit: report.fit.length } };
try {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  const lines = [];
  const outside = [];
  page.on(
    'console',
    (m) => m.type() !== 'debug' && lines.push(`${m.type()}: ${m.text()}`.slice(0, 300)),
  );
  page.on('pageerror', (e) => lines.push(`pageerror: ${e.message}`.slice(0, 300)));
  page.on('request', (r) => !r.url().startsWith(url) && outside.push(r.url().slice(0, 120)));
  page.on('response', (r) => r.status() >= 400 && lines.push(`http ${r.status()}: ${r.url()}`));
  await page.goto(url);
  try {
    await page.click('.rr-player-start', { timeout: 30_000 });
  } catch (e) {
    const body = await page.evaluate(() => document.body.innerText).catch(() => '?');
    throw new Error(`no start screen: ${body.slice(0, 400)} | ${lines.slice(0, 15).join(' | ')}`, {
      cause: e,
    });
  }
  await page.waitForTimeout(4000);
  const shot = await page.locator('canvas').screenshot();
  await page.screenshot({ path: join(outRoot, 'export-play.png') });
  const blank = await browser.newPage();
  result.pixels = await blank.evaluate(async (b64) => {
    const blob = await (await fetch(`data:image/png;base64,${b64}`)).blob();
    const bmp = await createImageBitmap(blob);
    const g = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d');
    g.drawImage(bmp, 0, 0);
    const d = g.getImageData(0, 0, bmp.width, bmp.height).data;
    let lit = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 30) lit++;
    return { w: bmp.width, h: bmp.height, litRatio: lit / (d.length / 4) };
  }, shot.toString('base64'));
  result.corner = await page.evaluate(() =>
    [...document.querySelectorAll('.rr-player-lines div')].map((d) => d.textContent),
  );
  result.fatal = await page.evaluate(
    () => document.querySelector('.rr-player-fatal')?.textContent ?? null,
  );
  result.csp = await page.evaluate(
    () =>
      document
        .querySelector('meta[http-equiv="Content-Security-Policy"]')
        ?.getAttribute('content') ?? null,
  );
  result.console = lines
    .filter((l) => !l.startsWith('log:') && !l.startsWith('info:'))
    .slice(0, 30);
  result.outsideRequests = outside;
  // the server's own list (the browser asks for /favicon.ico by itself; the export has none)
  result.notFound = served404;
  result.requests = requests.length;
} finally {
  await browser.close();
  server.close();
}
writeFileSync(join(outRoot, 'result.json'), JSON.stringify(result, null, 2));
console.log(`export: ok=${report.ok} files=${report.written.files} bytes=${report.size.bytes}`);
console.log(
  `play: ${JSON.stringify(result.pixels)} corner=${JSON.stringify(result.corner)} fatal=${JSON.stringify(result.fatal)}`,
);
console.log(`console: ${JSON.stringify(result.console)}`);
console.log(
  `outside requests: ${result.outsideRequests.length}, 404: ${JSON.stringify(result.notFound)}`,
);
console.log(`-> ${outRoot}/export-play.png`);
const ok =
  result.fatal === null &&
  result.pixels.litRatio > 0.005 &&
  result.outsideRequests.length === 0 &&
  result.notFound.every((p) => p === '/favicon.ico');
process.exit(ok ? 0 : 1);
