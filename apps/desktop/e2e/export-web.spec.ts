// F6-9 (plan f6-export, row F6-9): the web player export end to end.
//
// 1. The app (API endpoint on) opens the sample project (the e2e sketch root: its default scene
//    has a lit lane `voxels` (OutputMesh, deferred-lit), the `pointcloud` lane whose update stack
//    starts with the custom module file vfx/pointcloudUpdate.glsl, and the free particle lane
//    `free-particles` (stage-1 `acceleration`)). Stage 3 stays closed (F6-11): the output compiles
//    lanes and fields only while that view is open (F6-0 (3)), so `export.run` opens it itself,
//    waits for the compiles and closes it again.
// 2. `export.check` -> ok, then `export.run {dir}` into a temp folder. The player build is a
//    fresh `vite build` of apps/player into a temp folder (RENDER_RIFF_PLAYER_DIR: the e2e app
//    path is out-e2e/main, not apps/desktop).
// 3. The folder: export.json lists every file (relative paths inside the folder), shaders.json
//    has the custom module's shader, the script shims rr/api/*.js, no
//    absolute path / user name / temp folder in any file, no links.
// 4. Served as static files on 127.0.0.1 and opened in the INSTALLED Google Chrome (Playwright
//    `channel: 'chrome'`, headless; F6-0 (2)). It draws (lit pixel share above a floor), asks for
//    no shader the table lacks, makes no request outside the folder (and no 404), logs no
//    console error. The time from the start click to the first lit frame is logged ([f6-9]).
//    No installed Chrome: skipped with the reason.
import { execFileSync } from 'node:child_process';
import {
  createReadStream,
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import { homedir, tmpdir, userInfo } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from '@playwright/test';
import { launchApiApp } from './api-client';
import { expect, test } from './fixtures';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

type Report = {
  ok: boolean;
  problems: Record<string, unknown>;
  notes: string[];
  written: { dir: string; files: number } | null;
  size: { files: number; bytes: number; playerBytes: number; dataBytes: number };
};
type ExportJson = {
  scene: string;
  files: { path: string; kind: string; bytes: number }[];
};
type TableEntry = { kind: string; id: string; source: string; text: string };

/** Every file under `dir` (relative, `/`-separated); links are reported, not followed. */
function walk(dir: string, base = dir): { files: string[]; links: string[] } {
  const out = { files: [] as string[], links: [] as string[] };
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const rel = p
      .slice(base.length + 1)
      .split('\\')
      .join('/');
    const st = lstatSync(p);
    if (st.isSymbolicLink()) out.links.push(rel);
    else if (st.isDirectory()) {
      const sub = walk(p, base);
      out.files.push(...sub.files);
      out.links.push(...sub.links);
    } else out.files.push(rel);
  }
  return out;
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
};

/** A plain static server of `site` (no rewrites: a missing file is a 404, as on a static host). */
async function serve(site: string) {
  const requests: string[] = [];
  const notFound: string[] = [];
  const server: Server = createServer((req, res) => {
    const path = decodeURIComponent((req.url ?? '/').split('?')[0]!);
    const file = resolve(site, `.${path.endsWith('/') ? `${path}index.html` : path}`);
    requests.push(path);
    if (!file.startsWith(`${site}/`) || !existsSync(file) || !statSync(file).isFile()) {
      notFound.push(path);
      res.statusCode = 404;
      return void res.end('not found');
    }
    res.setHeader('content-type', TYPES[extname(file)] ?? 'application/octet-stream');
    createReadStream(file).pipe(res);
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}/`,
    requests,
    notFound,
    close: () => new Promise<void>((ok) => server.close(() => ok())),
  };
}

/** Share of pixels brighter than black (sum of RGB > 30) in a PNG, decoded by Chrome itself. */
async function litShare(decoder: Page, png: Buffer): Promise<number> {
  return decoder.evaluate(async (b64) => {
    const blob = await (await fetch(`data:image/png;base64,${b64}`)).blob();
    const bmp = await createImageBitmap(blob);
    const g = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d')!;
    g.drawImage(bmp, 0, 0);
    const d = g.getImageData(0, 0, bmp.width, bmp.height).data;
    let lit = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i]! + d[i + 1]! + d[i + 2]! > 30) lit++;
    return lit / (d.length / 4);
  }, png.toString('base64'));
}

const LIT_FLOOR = 0.005;

test('F6-9: export a project with a lit lane, a custom module and the free lane; it plays in Chrome', async () => {
  test.setTimeout(300_000);
  const work = mkdtempSync(join(tmpdir(), 'rr-e2e-export-'));
  const playerDir = join(work, 'player');
  const site = join(work, 'site');
  const launched = await chromium
    .launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu'] })
    .catch((e: unknown) => String(e));
  if (typeof launched === 'string') {
    rmSync(work, { recursive: true, force: true });
    test.skip(
      true,
      `no installed Google Chrome for Playwright channel 'chrome': ${launched.slice(0, 200)}`,
    );
    return;
  }
  const browser: Browser = launched;
  // the player build the app copies (as `npm run build -w @render-riff/player`, into a temp folder)
  execFileSync(
    join(repo, 'node_modules/.bin/vite'),
    [
      'build',
      '--config',
      join(repo, 'apps/player/vite.config.ts'),
      '--outDir',
      playerDir,
      '--emptyOutDir',
      '--logLevel',
      'warn',
    ],
    { cwd: join(repo, 'apps/player'), stdio: 'pipe' },
  );
  expect(existsSync(join(playerDir, 'index.html'))).toBe(true);

  const {
    app,
    client,
    dir: apiDir,
  } = await launchApiApp({
    env: { RENDER_RIFF_PLAYER_DIR: playerDir },
  });
  const sketchRoot = app.hook.sketchRoot;
  try {
    // ---- 1. the fixture project and Stage 3 ----------------------------------------------------
    const scene = await client.result<{
      scene: {
        entities: { id: string; components: { type: string; data: { lane?: string } }[] }[];
      };
    }>('scene.get', { layer: 'authored' });
    const lanes = scene.scene.entities.flatMap((e) =>
      e.components.filter((c) => c.type === 'particles').map((c) => c.data.lane),
    );
    expect(lanes).toEqual(expect.arrayContaining(['free-particles', 'voxels', 'pointcloud']));
    expect(readFileSync(join(sketchRoot, 'vfx/pointcloud.vfx.json'), 'utf8')).toContain(
      'pointcloudUpdate.glsl',
    );
    expect(readFileSync(join(sketchRoot, 'vfx/voxels.vfx.json'), 'utf8')).toContain('OutputMesh');

    // Stage 3 is closed: the check is ok and says the export will open it (F6-11)
    const check = await client.result<Report>('export.check', {});
    expect(check.ok, JSON.stringify(check.problems)).toBe(true);
    expect(check.notes.join('\n')).toContain('will open it by itself');

    // ---- 2. export through the API -------------------------------------------------------------
    const t0 = Date.now();
    const report = await client.result<Report>('export.run', { dir: site });
    const exportMs = Date.now() - t0;
    expect(report.ok, JSON.stringify(report.problems)).toBe(true);
    expect(report.written?.files).toBeGreaterThan(0);
    // and Stage 3 is closed again afterwards
    const after = await client.result<Report>('export.check', {});
    expect(after.notes.join('\n')).toContain('will open it by itself');

    // ---- 3. the folder -------------------------------------------------------------------------
    const manifest = JSON.parse(readFileSync(join(site, 'export.json'), 'utf8')) as ExportJson;
    const onDisk = walk(site);
    expect(onDisk.links).toEqual([]);
    expect(onDisk.files.sort()).toEqual(
      [...manifest.files.map((f) => f.path), 'export.json'].sort(),
    );
    for (const f of manifest.files) {
      expect(f.path, 'a relative path inside the folder').not.toMatch(
        /^\/|^[A-Za-z]:|(^|\/)\.\.(\/|$)|\\/,
      );
      expect(statSync(join(site, f.path)).size, f.path).toBe(f.bytes);
    }
    expect(onDisk.files).toEqual(
      expect.arrayContaining(['index.html', 'shaders.json', 'favicon.svg']),
    );
    // the script shims the exported scripts import (F6-7)
    expect(onDisk.files.filter((p) => /^rr\/api\/.+\.js$/.test(p)).length).toBeGreaterThan(0);
    const table = (
      JSON.parse(readFileSync(join(site, 'shaders.json'), 'utf8')) as {
        table: Record<string, TableEntry>;
      }
    ).table;
    const entries = Object.values(table);
    // the custom module file of the pointcloud lane (id = its stack entry id; source = the sketch)
    expect(
      entries.some((e) => e.kind === 'vfxModule' && e.id === 'pointcloudUpdate'),
      JSON.stringify(entries.map((e) => `${e.kind}/${e.id} ${e.source}`)),
    ).toBe(true);
    // The free lane: neither the app nor the player sent a compile of `acceleration` here
    // (2026-12-22: the table holds fieldUpdate and pointcloudUpdate only). When one is sent (G2c: kind `vfxModule`), the player's zero-missing
    // check below covers it.
    console.log(`[f6-9] table: ${entries.map((e) => `${e.kind}/${e.id}`).join(', ')}`);
    for (const e of entries) expect(e.text.length, `${e.kind}/${e.id}`).toBeGreaterThan(0);
    // no path outside the folder in any file: the project, temp and home folders, the user name
    const outside = [
      sketchRoot,
      work,
      tmpdir(),
      homedir(),
      app.userData,
      `/${userInfo().username}/`,
    ];
    const leaks: string[] = [];
    for (const p of onDisk.files) {
      const text = readFileSync(join(site, p), 'latin1');
      for (const o of outside) if (text.includes(o)) leaks.push(`${p}: ${o}`);
      if (/file:\/\//.test(text) && !p.startsWith('assets/')) leaks.push(`${p}: file://`);
    }
    expect(leaks).toEqual([]);

    // ---- 4. served over http, opened in headless Chrome ----------------------------------------
    const server = await serve(site);
    try {
      const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
      const decoder = await browser.newPage();
      const errors: string[] = [];
      const missing: string[] = [];
      const outsideRequests: string[] = [];
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text().slice(0, 300));
        if (m.text().includes('is not in the export')) missing.push(m.text().slice(0, 300));
      });
      page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`.slice(0, 300)));
      page.on('request', (r) => {
        if (!r.url().startsWith(server.url)) outsideRequests.push(r.url().slice(0, 160));
      });
      const g0 = Date.now();
      await page.goto(server.url);
      await page.locator('.rr-player-start').waitFor({ timeout: 30_000 });
      const startScreenMs = Date.now() - g0;
      const c0 = Date.now();
      await page.click('.rr-player-start');
      // first lit frame: screenshots of the canvas until it is not black (WebGPU canvases read
      // back black in the page, F6-0 (2): screenshots only)
      let firstFrameMs = -1;
      while (Date.now() - c0 < 30_000) {
        const share = await litShare(decoder, await page.locator('canvas').screenshot());
        if (share > LIT_FLOOR) {
          firstFrameMs = Date.now() - c0;
          break;
        }
      }
      // let it run, then look again
      await page.waitForTimeout(3000);
      const lit = await litShare(decoder, await page.locator('canvas').screenshot());
      const fatal = await page.evaluate(
        () => document.querySelector('.rr-player-fatal')?.textContent ?? null,
      );
      const corner = await page.evaluate(() =>
        [...document.querySelectorAll('.rr-player-lines div')].map((d) => d.textContent ?? ''),
      );
      console.log(
        `[f6-9] export ${exportMs} ms (${report.size.files} files, ${report.size.bytes} B, data ${report.size.dataBytes} B, ${entries.length} shaders); start screen ${startScreenMs} ms; click -> first lit frame ${firstFrameMs} ms; lit ${(lit * 100).toFixed(1)}%; requests ${server.requests.length}`,
      );
      expect(fatal).toBeNull();
      expect(firstFrameMs, 'a lit frame within 30 s of the click').toBeGreaterThanOrEqual(0);
      expect(lit).toBeGreaterThan(LIT_FLOOR);
      expect(missing, 'requests the shader table lacks').toEqual([]);
      expect(corner.filter((l) => l.includes('is not in the export'))).toEqual([]);
      expect(outsideRequests, 'requests outside the folder').toEqual([]);
      expect(server.notFound, 'files the folder lacks').toEqual([]);
      expect(errors, 'console errors').toEqual([]);
      await page.screenshot({ path: test.info().outputPath('export-play.png') });
    } finally {
      await server.close();
    }
  } finally {
    await browser.close();
    client.socket.destroy();
    await app.close();
    rmSync(apiDir, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  }
});
