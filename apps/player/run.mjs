/* global process, console, window, document, navigator, fetch, createImageBitmap, OffscreenCanvas */
// F6-6 dev check of the player (the e2e is F6-9). Starts the dev server, opens the page in the
// INSTALLED Google Chrome (Playwright `channel: 'chrome'`, headless; no browser download):
//   1. record: `?record=1`, click start, save the compiled shaders as fixture/shaders.json;
//   2. play: the fixture through the table, click start, screenshot, count lit pixels;
//   3. missing: shaders.json with one entry removed -> a corner line names the shader;
//   4. nogpu: navigator.gpu removed -> the requirement text.
// Run under the focus watch:  bash scripts/frontmost-watch.sh -- node apps/player/run.mjs
// Output: $PLAYER_OUT (default $TMPDIR/f6-6-player): play.png, missing.png, nogpu.png, result.json.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = process.env.PLAYER_OUT ?? resolve(process.env.TMPDIR ?? '/tmp', 'f6-6-player');
mkdirSync(outDir, { recursive: true });
const server = await createServer({
  configFile: resolve(here, 'vite.config.ts'),
  logLevel: 'warn',
});
await server.listen();
const url = 'http://127.0.0.1:5198/?export=fixture/';
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-unsafe-webgpu'],
});
const result = {};

async function open(name, query = '', setup = async () => {}) {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  const lines = [];
  page.on(
    'console',
    (m) => m.type() !== 'debug' && lines.push(`${m.type()}: ${m.text()}`.slice(0, 300)),
  );
  page.on('response', (r) => r.status() >= 400 && lines.push(`http ${r.status()}: ${r.url()}`));
  page.on('pageerror', (e) => lines.push(`pageerror: ${e.message}`.slice(0, 300)));
  await setup(page);
  await page.goto(url + query);
  return { page, lines };
}

async function litRatio(page) {
  const shot = await page.locator('canvas').screenshot();
  // decoded in a blank page: the player page's CSP (connect-src 'self') refuses a data: fetch
  const blank = await browser.newPage();
  const r = await blank.evaluate(async (b64) => {
    const blob = await (await fetch(`data:image/png;base64,${b64}`)).blob();
    const bmp = await createImageBitmap(blob);
    const g = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d');
    g.drawImage(bmp, 0, 0);
    const d = g.getImageData(0, 0, bmp.width, bmp.height).data;
    let lit = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 30) lit++;
    return { w: bmp.width, h: bmp.height, litRatio: lit / (d.length / 4) };
  }, shot.toString('base64'));
  await blank.close();
  return r;
}

async function clickStart(page, lines) {
  try {
    await page.click('.rr-player-start', { timeout: 30_000 });
  } catch (e) {
    const body = await page.evaluate(() => document.body.innerText).catch(() => '?');
    throw new Error(`no start screen: ${body.slice(0, 400)} | ${lines.slice(0, 15).join(' | ')}`, {
      cause: e,
    });
  }
}

const cornerLines = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.rr-player-lines div')].map((d) => d.textContent),
  );

try {
  {
    const { page, lines } = await open('record', '&record=1');
    await clickStart(page, lines);
    await page.waitForTimeout(5000);
    result.record = {
      saved: await page.evaluate(() => window.__player.saveTable()),
      console: lines.slice(0, 20),
    };
    await page.close();
  }
  {
    const { page, lines } = await open('play');
    await clickStart(page, lines);
    const t0 = Date.now();
    await page.waitForTimeout(4000);
    result.play = {
      pixels: await litRatio(page),
      playing: await page.evaluate(async () =>
        (await (await window.__player.boot).started)?.editor.playing(),
      ),
      corner: await cornerLines(page),
      console: lines.filter((l) => !l.startsWith('log:') && !l.startsWith('info:')).slice(0, 30),
      waitedMs: Date.now() - t0,
    };
    await page.screenshot({ path: resolve(outDir, 'play.png') });
    await page.close();
  }
  {
    const { page } = await open('missing', '', (p) =>
      p.route('**/fixture/shaders.json', async (route) => {
        const r = await route.fetch();
        const j = await r.json();
        const keys = Object.keys(j.table);
        const drop = keys.find((k) => k.startsWith('slot/')) ?? keys[0];
        delete j.table[drop];
        await route.fulfill({ response: r, json: j });
      }),
    );
    await clickStart(page, []);
    await page.waitForTimeout(4000);
    result.missing = { corner: await cornerLines(page) };
    await page.screenshot({ path: resolve(outDir, 'missing.png') });
    await page.close();
  }
  {
    const { page } = await open('nogpu', '', (p) =>
      p.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined })),
    );
    await page.waitForSelector('.rr-player-fatal', { timeout: 30_000 });
    result.nogpu = { text: await page.textContent('.rr-player-fatal') };
    await page.screenshot({ path: resolve(outDir, 'nogpu.png') });
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}
writeFileSync(resolve(outDir, 'result.json'), JSON.stringify(result, null, 2));
console.log(`record: ${result.record?.saved}`);
console.log(
  `play: ${JSON.stringify(result.play?.pixels)} playing=${result.play?.playing} corner=${JSON.stringify(result.play?.corner)}`,
);
console.log(`missing: ${JSON.stringify(result.missing?.corner)}`);
console.log(`nogpu: ${result.nogpu?.text}`);
console.log(`-> ${outDir}/result.json`);
