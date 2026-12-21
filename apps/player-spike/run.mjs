/* global process, console, navigator, isSecureContext, window, setTimeout, structuredClone, document, createImageBitmap, OffscreenCanvas, fetch */
// F6-0 spike runner (throwaway). Starts the spike's Vite dev server, opens it in the INSTALLED
// Google Chrome (Playwright `channel: 'chrome'`, headless; no browser download), checks
// navigator.gpu, reads the canvas back, saves a screenshot and the request log.
//   bash scripts/frontmost-watch.sh -- node apps/player-spike/run.mjs [scenario]
// scenario: base (default) | toggle (question 3: disabled entity / lane enabled later)
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = process.env.SPIKE_OUT ?? resolve(process.env.TMPDIR ?? '/tmp', 'f6-0-spike');
mkdirSync(outDir, { recursive: true });
const scenario = process.argv[2] ?? 'base';

const server = await createServer({
  configFile: resolve(here, 'vite.config.ts'),
  logLevel: 'warn',
});
await server.listen();
const url = 'http://127.0.0.1:5199/';
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: (process.env.SPIKE_ARGS ?? '--enable-unsafe-webgpu').split(' ').filter(Boolean),
});
const result = { scenario };
try {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  const consoleLines = [];
  page.on('console', (m) => consoleLines.push(`${m.type()}: ${m.text()}`.slice(0, 300)));
  page.on('requestfailed', (r) => consoleLines.push(`requestfailed: ${r.url()}`));
  page.on(
    'response',
    (r) => r.status() >= 400 && consoleLines.push(`http ${r.status()}: ${r.url()}`),
  );
  page.on('pageerror', (e) => consoleLines.push(`pageerror: ${e.message}`.slice(0, 300)));
  // probe first (a blank page) so a missing adapter is reported apart from the app's own errors
  await page.goto(url);
  result.gpu = await page.evaluate(async () => {
    if (!navigator.gpu) return { gpu: false, secure: isSecureContext, ua: navigator.userAgent };
    const a = await navigator.gpu.requestAdapter();
    if (!a) return { gpu: true, adapter: null };
    const info = a.info ?? {};
    return {
      gpu: true,
      adapter: {
        vendor: info.vendor,
        architecture: info.architecture,
        maxStorageBufferBindingSize: a.limits.maxStorageBufferBindingSize,
      },
    };
  });
  await page.waitForFunction(() => !!window.__spike, null, { timeout: 30_000 });
  await page.waitForTimeout(4000);
  if (scenario === 'toggle') {
    // question (3): log what the output requests when entities / lanes change after boot
    result.toggle = await page.evaluate(async () => {
      const s = window.__spike;
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const base = structuredClone(s.defaultScene());
      const ents = base.entities ?? [];
      const summary = ents.map((e) => ({
        id: e.id,
        enabled: e.enabled,
        comps: Object.keys(e.components ?? {}),
      }));
      s.note('scenario', 'disable every entity');
      const off = structuredClone(base);
      for (const e of off.entities)
        for (const c of e.components) c.data = { ...c.data, enabled: false };
      s.setScene(off);
      await wait(2500);
      s.note('scenario', 're-enable every entity');
      s.setScene(structuredClone(base));
      await wait(2500);
      s.note('scenario', 'add a disabled sdf actor (map spike-blob)');
      s.setScene(s.withDisabledSdf());
      await wait(2500);
      return summary;
    });
  }
  result.pixels = await page.evaluate(async () => {
    const c = document.getElementById('c');
    const bmp = await createImageBitmap(c);
    const o = new OffscreenCanvas(bmp.width, bmp.height);
    const g = o.getContext('2d');
    g.drawImage(bmp, 0, 0);
    const d = g.getImageData(0, 0, bmp.width, bmp.height).data;
    let lit = 0;
    const colors = new Set();
    for (let i = 0; i < d.length; i += 4) {
      if (d[i] + d[i + 1] + d[i + 2] > 30) lit++;
      if (i % 4000 === 0) colors.add(`${d[i] >> 4},${d[i + 1] >> 4},${d[i + 2] >> 4}`);
    }
    return {
      w: bmp.width,
      h: bmp.height,
      litRatio: lit / (d.length / 4),
      distinctColors: colors.size,
    };
  });
  // the in-page readback above reads black (a WebGPU canvas's texture is gone after present);
  // the compositor screenshot holds the frame: decode it in the page and count lit pixels
  const shot = await page.locator('#c').screenshot();
  result.screenshotPixels = await page.evaluate(async (b64) => {
    const blob = await (await fetch(`data:image/png;base64,${b64}`)).blob();
    const bmp = await createImageBitmap(blob);
    const o = new OffscreenCanvas(bmp.width, bmp.height);
    const g = o.getContext('2d');
    g.drawImage(bmp, 0, 0);
    const d = g.getImageData(0, 0, bmp.width, bmp.height).data;
    let lit = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 30) lit++;
    return { w: bmp.width, h: bmp.height, litRatio: lit / (d.length / 4) };
  }, shot.toString('base64'));
  result.playing = await page.evaluate(() => window.__spike.playing());
  result.log = await page.evaluate(() => window.__spike.log);
  result.console = consoleLines.slice(0, 80);
  await page.screenshot({ path: resolve(outDir, `${scenario}.png`) });
} finally {
  await browser.close();
  await server.close();
}
writeFileSync(resolve(outDir, `${scenario}.json`), JSON.stringify(result, null, 2));
console.log(
  `gpu=${JSON.stringify(result.gpu)} pixels=${JSON.stringify(result.pixels)} screenshot=${JSON.stringify(result.screenshotPixels)} playing=${result.playing}`,
);
console.log(
  `log entries=${result.log?.length} console=${result.console?.length} -> ${outDir}/${scenario}.json`,
);
