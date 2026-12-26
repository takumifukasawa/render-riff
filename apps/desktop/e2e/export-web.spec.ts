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
// 5. F6-13: before the export the project's own acceleration (not the engine default) is saved
//    and applied in the app; the table holds its compile (`vfxModule/acceleration`) and the
//    player asks for it: a second page served with that entry under another key names it as
//    missing.
// 6. F6-R1 failure texts in the browser: the folder opened over file:// shows the "serve it over
//    http(s)" text (a classic script; the module is blocked there); a GPU device request that
//    fails after the adapter probe shows the adapter / device text after the start click, not a
//    black canvas.
//    PA1: a script that throws is one corner line and the picture goes on; the line about a lost GPU
//    device goes away after the recovery.
//    No installed Chrome: skipped with the reason.
// 7. MD1: the same export from the File menu (folder from the e2e hook, the confirm step clicked).
// 8. FU4 (second test): two free-particles entities on an edited vfx/freeParticles.vfx.json. VX1b:
//    then a copy of it with a `Value` that an expression reads, for two numbers of the value.
//    VX1c: the effect itself has the same `Value` and expression then, and a second module file.
// 8. M2e: material files: two GLSL files, a declared param set in the file and by an entity, and a
//    `default` without a shader show the colours of the app in Chrome, from the first frame after
//    the start screen.
// 9. G5P7: post passes: two at different points (one reads `prev`), values from the file, one that is
//    off: the colours of the app and of the arithmetic in Chrome; an edit of a pass's shader that
//    was applied and not saved stops the export; one before bloom, and a shader file that was renamed.
//    PL1: the project's own `grade()` (in a renamed file) and full fragment pass too, from the first
//    frame after the start screen.
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import { homedir, tmpdir, userInfo } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, type Browser, type Page } from '@playwright/test';
import { decomposeRigid } from '../../../packages/scene/src/pose';
import { rolePathOf, rot, rotQuat, testEntity } from '../../../packages/scene/src/test-builders';
import { legacyVfxLaneEntity } from '../../../packages/scene/src/vfx-instances';
import type { SceneGetResult } from '../src/shared/api/methods-document';
import type { GraphGetResult } from '../src/shared/api/methods-graph';
import type { VfxApplyApiResult } from '../src/shared/api/methods-vfx';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import { launchApiApp } from './api-client';
import { expect, test } from './fixtures';
import {
  png,
  quarters,
  BLUE as BLUE_PIXEL,
  GREEN as GREEN_PIXEL,
  RED,
  YELLOW,
} from './test-images';
import { seedSketchRoot } from './sketch-root';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

type Report = {
  ok: boolean;
  problems: Record<string, unknown>;
  notes: string[];
  warnings: string[];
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
    close: () =>
      new Promise<void>((ok) => {
        server.closeAllConnections();
        server.close(() => ok());
      }),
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

/** F6-13: the project's acceleration, not the engine's default (a weaker spring, a stronger flow). */
const PROJECT_ACCELERATION = `vec3 acceleration(vec3 position, vec3 velocity, float time) {
    vec3 toCenter = -position * 0.9;
    vec3 swirl = cross(vec3(0.0, 1.0, 0.0), position) * 1.7;
    vec3 flow = vec3(
        sin(position.y * 2.0 + time),
        sin(position.z * 2.0 + time * 1.1),
        sin(position.x * 2.0 + time * 0.9)
    );
    return toCenter + (swirl - velocity) * 0.5 + flow * 1.25;
}
`;

/** The installed Google Chrome (headless, WebGPU), or why there is none. */
async function launchChrome(): Promise<Browser | string> {
  return chromium
    .launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu'] })
    .catch(
      (e: unknown) =>
        `no installed Google Chrome for Playwright channel 'chrome': ${String(e).slice(0, 200)}`,
    );
}

/** The player build the app copies (as `npm run build -w @render-riff/player`) into `outDir`. */
function buildPlayer(outDir: string): void {
  execFileSync(
    join(repo, 'node_modules/.bin/vite'),
    [
      'build',
      '--config',
      join(repo, 'apps/player/vite.config.ts'),
      '--outDir',
      outDir,
      '--emptyOutDir',
      '--logLevel',
      'warn',
    ],
    { cwd: join(repo, 'apps/player'), stdio: 'pipe' },
  );
  expect(existsSync(join(outDir, 'index.html'))).toBe(true);
}

test('F6-9: export a project with a lit lane, a custom module and the free lane; it plays in Chrome', async () => {
  test.setTimeout(300_000);
  const work = mkdtempSync(join(tmpdir(), 'rr-e2e-export-'));
  const playerDir = join(work, 'player');
  const site = join(work, 'site');
  const browser = await launchChrome();
  if (typeof browser === 'string') {
    rmSync(work, { recursive: true, force: true });
    test.skip(true, browser);
    return;
  }
  buildPlayer(playerDir);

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
    // F6-13: the project's own acceleration (differs from the engine's built-in lane), saved and
    // applied in the app as a user does: the output now runs it, so the export must carry it
    // (the Code tab shows this function: editor.save writes the editor's text to its file)
    await client.result('commands.run', {
      id: 'editor.save',
      args: { text: PROJECT_ACCELERATION },
    });
    const accelFile = join(sketchRoot, 'default/acceleration.glsl');
    await expect
      .poll(() => (existsSync(accelFile) ? readFileSync(accelFile, 'utf8') : '(none)'), {
        message: 'editor.save wrote the project acceleration',
        timeout: 10_000,
      })
      .toBe(PROJECT_ACCELERATION);
    const accel = await client.result<{ result: { function: string; status: string } }>(
      'commands.run',
      {
        id: 'editor.apply',
        args: { function: 'free-particles.acceleration', text: PROJECT_ACCELERATION },
      },
    );
    expect(accel.result).toMatchObject({
      function: 'free-particles.acceleration',
      status: 'applied',
    });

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

    // MD1: File > Export Web Player... writes the same table; main asks the editor for it again
    // right before the write (without an answer the export fails)
    const menuSite = join(work, 'menu-site');
    await app.hook.app.evaluate(({ Menu }, out) => {
      (globalThis as { __renderRiffExportDialog?: string }).__renderRiffExportDialog = out;
      Menu.getApplicationMenu()!.getMenuItemById('export-web-player')!.click();
    }, menuSite);
    await app.hook.editor.getByTestId('export-confirm-go').click({ timeout: 90_000 });
    await expect
      .poll(() => existsSync(join(menuSite, 'index.html')), { timeout: 90_000 })
      .toBe(true);
    const tableKeys = (dir: string) =>
      Object.keys(
        (JSON.parse(readFileSync(join(dir, 'shaders.json'), 'utf8')) as { table: object }).table,
      ).sort();
    await expect.poll(() => tableKeys(menuSite)).toEqual(tableKeys(site));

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
    // F6-13: the free lane's applied acceleration (G2c: kind `vfxModule`, id `acceleration`;
    // source `default`. The project's vfx/freeParticlesAcceleration.glsl, compiled to check its
    // effect file, has the same id and source `vfx`)
    const free = Object.entries(table).find(
      ([, e]) => e.kind === 'vfxModule' && e.id === 'acceleration' && e.source === 'default',
    );
    expect(free, JSON.stringify(entries.map((e) => `${e.kind}/${e.id}`))).toBeDefined();
    console.log(
      `[f6-9] table: ${Object.entries(table)
        .map(([k, e]) => `${k.slice(0, -56)} (${e.source})`)
        .join(', ')}`,
    );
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
      // the bundle and the file:// check (F6-R1) carry the text "file://", not a path
      if (/file:\/\//.test(text) && !p.startsWith('assets/') && p !== 'file-protocol.js')
        leaks.push(`${p}: file://`);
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
      await page.locator('.rr-player-start').waitFor({ state: 'detached', timeout: 30_000 });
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

      // F6-13: the player runs the project's acceleration, not the built-in lane: served with that
      // entry under another key (still there, so the player knows the app applied one), the
      // player's request for the exported text misses it and names it as missing
      await page.close();
      const p0 = Date.now();
      const [freeKey] = free!;
      const without = await browser.newPage({ viewport: { width: 480, height: 270 } });
      const missing2: string[] = [];
      without.on('console', (m) => {
        if (m.text().includes('is not in the export')) missing2.push(m.text().slice(0, 300));
      });
      await without.route('**/shaders.json', async (route) => {
        const body = JSON.parse(readFileSync(join(site, 'shaders.json'), 'utf8')) as {
          table: Record<string, TableEntry>;
        };
        body.table[`vfxModule/acceleration/${'0'.repeat(64)}`] = body.table[freeKey]!;
        delete body.table[freeKey];
        await route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
      });
      await without.goto(server.url);
      await without.locator('.rr-player-start').waitFor({ timeout: 30_000 });
      await without.click('.rr-player-start');
      console.log(`[f6-13] second page started in ${Date.now() - p0} ms`);
      await expect
        .poll(
          async () =>
            (
              await without.evaluate(() =>
                [...document.querySelectorAll('.rr-player-lines div')].map(
                  (d) => d.textContent ?? '',
                ),
              )
            ).find((l) => l.includes('is not in the export')) ??
            missing2[0] ??
            '',
          { timeout: 30_000 },
        )
        .toContain('vfxModule/acceleration');
      console.log(`[f6-13] free lane entry re-keyed: named missing in ${Date.now() - p0} ms`);
      await without.close();

      // ---- 6. F6-R1: failure texts that need a browser ----------------------------------------
      const fatalOf = (pg: Page) =>
        pg.evaluate(() =>
          [...document.querySelectorAll('.rr-player-fatal')].map((d) => d.textContent ?? ''),
        );
      const local = await browser.newPage();
      await local.goto(pathToFileURL(join(site, 'index.html')).href);
      await expect.poll(() => fatalOf(local), { timeout: 10_000 }).toHaveLength(1);
      expect((await fatalOf(local))[0]).toMatch(/^Opened from file:\/\/ .*http\(s\)/);
      await local.close();

      const noDevice = await browser.newPage({ viewport: { width: 480, height: 270 } });
      await noDevice.addInitScript(() => {
        const g = globalThis as unknown as { GPUAdapter: { prototype: Record<string, unknown> } };
        g.GPUAdapter.prototype['requestDevice'] = () =>
          Promise.reject(new Error('F6-R1 test: requestDevice refused'));
      });
      await noDevice.goto(server.url);
      await noDevice.locator('.rr-player-start').waitFor({ timeout: 30_000 });
      await noDevice.click('.rr-player-start');
      await expect
        .poll(() => fatalOf(noDevice), { timeout: 15_000 })
        .toEqual([expect.stringMatching(/adapter or device.*F6-R1 test: requestDevice refused/s)]);
      await noDevice.close();

      // ---- 7. PA1: a script that throws, and a device that is lost and comes back ---------------
      const linesOf = (pg: Page) =>
        pg.evaluate(() =>
          [...document.querySelectorAll('.rr-player-lines div')].map((d) => d.textContent ?? ''),
        );
      const boom = await browser.newPage({ viewport: { width: 480, height: 270 } });
      const said: string[] = [];
      boom.on('console', (m) => said.push(m.text()));
      await boom.addInitScript(() => {
        type Dev = { destroy(): void };
        const g = globalThis as unknown as {
          GPUAdapter: { prototype: { requestDevice(d?: unknown): Promise<Dev> } };
          __devices: Dev[];
        };
        g.__devices = [];
        const request = g.GPUAdapter.prototype.requestDevice;
        g.GPUAdapter.prototype.requestDevice = async function (d) {
          const device = await request.call(this, d);
          g.__devices.push(device);
          return device;
        };
      });
      const json = (path: string) =>
        JSON.parse(readFileSync(join(site, path), 'utf8')) as Record<string, unknown>;
      await boom.route('**/export.json', (route) =>
        route.fulfill({
          json: { ...json('export.json'), scripts: ['scripts/boom.ts'] },
        }),
      );
      await boom.route('**/scripts/boom.js', (route) =>
        route.fulfill({
          contentType: 'text/javascript',
          body: `import { defineComponent } from '../rr/api/render-riff.js';
export const Boom = defineComponent({ id: 'boom', update() { throw new Error('<b>boom</b>'); } });
`,
        }),
      );
      await boom.route(`**/scenes/${manifest.scene}.scene.json`, (route) => {
        const file = json(`scenes/${manifest.scene}.scene.json`) as {
          scene: { entities: object[] };
        };
        const thrower = (id: string) =>
          testEntity({ id, components: [{ id: 'c', type: 'boom', data: {} }] });
        return route.fulfill({
          json: {
            ...file,
            scene: {
              ...file.scene,
              entities: [...file.scene.entities, thrower('boom-1'), thrower('boom-2')],
            },
          },
        });
      });
      await boom.goto(server.url);
      await boom.locator('.rr-player-start').waitFor({ timeout: 30_000 });
      await boom.click('.rr-player-start');
      await expect
        .poll(() => linesOf(boom), { timeout: 30_000 })
        .toEqual(['Script boom: update threw: <b>boom</b>']);
      expect(await litShare(decoder, await boom.locator('canvas').screenshot())).toBeGreaterThan(
        LIT_FLOOR,
      );
      await boom.evaluate(() =>
        (globalThis as unknown as { __devices: { destroy(): void }[] }).__devices.at(-1)!.destroy(),
      );
      await expect
        .poll(() => said.some((t) => /^\[player\] The GPU device was lost/.test(t)), {
          timeout: 15_000,
        })
        .toBe(true);
      await expect
        .poll(() => linesOf(boom), { timeout: 30_000 })
        .toEqual(['Script boom: update threw: <b>boom</b>']);
      expect(await fatalOf(boom)).toEqual([]);
      await boom.close();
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

/** The shipped acceleration around a point one unit higher: every cloud that runs it sits higher. */
const HIGHER = `vec3 acceleration(vec3 position, vec3 velocity, float time) {
    vec3 p = position - vec3(0.0, 1.0, 0.0);
    vec3 swirl = cross(vec3(0.0, 1.0, 0.0), p) * 1.2;
    vec3 flow = vec3(sin(p.y * 3.0 + time), sin(p.z * 3.0 + time * 1.3), sin(p.x * 3.0 + time * 0.7));
    return -p * 1.5 + (swirl - velocity) * 0.6 + flow;
}
`;

/** VX1c: a module file that changes nothing to see. */
const STILL = `/* rr-module
{"doc": "e2e: x stays.", "reads": ["particle.velocity"], "writes": ["particle.velocity"], "params": {}}
*/
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime) {
    particle.velocity.x *= 1.0;
}
`;

type Cloud = { left: number; right: number; y: number };
/** Pixels that are clearly green / clearly red: count per half, mean height (0 = top, 1 = bottom). */
async function cloudsOf(decoder: Page, png: Buffer): Promise<{ green: Cloud; red: Cloud }> {
  return decoder.evaluate(async (b64) => {
    const blob = await (await fetch(`data:image/png;base64,${b64}`)).blob();
    const bmp = await createImageBitmap(blob);
    const g = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d')!;
    g.drawImage(bmp, 0, 0);
    const d = g.getImageData(0, 0, bmp.width, bmp.height).data;
    const cloud = (main: 0 | 1) => {
      const c = { left: 0, right: 0, y: 0 };
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + main]! < 60 || d[i + main]! < 1.5 * d[i + 1 - main]!) continue;
        const px = i / 4;
        c[px % bmp.width < bmp.width / 2 ? 'left' : 'right']++;
        c.y += Math.floor(px / bmp.width) / bmp.height;
      }
      c.y /= Math.max(1, c.left + c.right);
      return c;
    };
    return { green: cloud(1), red: cloud(0) };
  }, png.toString('base64'));
}

test('FU4: two free-particles entities on an edited effect play as two clouds in Chrome, without and with an applied acceleration', async () => {
  test.setTimeout(300_000);
  const work = mkdtempSync(join(tmpdir(), 'rr-e2e-export-free-'));
  const playerDir = join(work, 'player');
  const browser = await launchChrome();
  if (typeof browser === 'string') {
    rmSync(work, { recursive: true, force: true });
    test.skip(true, browser);
    return;
  }
  buildPlayer(playerDir);
  const {
    app,
    client,
    dir: apiDir,
  } = await launchApiApp({ env: { RENDER_RIFF_PLAYER_DIR: playerDir } });
  /** Export into `<work>/<name>`, play it in Chrome, and look at the clouds after 3 s. */
  const exportAndLook = async (name: string) => {
    const site = join(work, name);
    const report = await client.result<Report>('export.run', { dir: site });
    expect(report.ok, JSON.stringify(report.problems)).toBe(true);
    const manifest = JSON.parse(readFileSync(join(site, 'export.json'), 'utf8')) as ExportJson;
    expect(manifest.files.map((f) => f.path)).toContain('vfx/freeParticles.vfx.json');
    const server = await serve(site);
    try {
      const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
      const decoder = await browser.newPage();
      const errors: string[] = [];
      page.on('console', (m) => {
        if (m.type() === 'error' || m.text().includes('is not in the export'))
          errors.push(m.text().slice(0, 300));
      });
      page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`.slice(0, 300)));
      // RX1: the field's file arrives late: the player must not ask for the default's shader first
      await page.route('**/field/fieldUpdate.glsl', async (r) => {
        await new Promise((done) => setTimeout(done, 2000));
        await r.continue();
      });
      await page.goto(server.url);
      await page.locator('.rr-player-start').waitFor({ timeout: 30_000 });
      await page.click('.rr-player-start');
      const look = async () => cloudsOf(decoder, await page.locator('canvas').screenshot());
      await expect
        .poll(async () => (await look()).red.right, { timeout: 30_000 })
        .toBeGreaterThan(200);
      await page.waitForTimeout(3000); // the acceleration moves them to where they stay
      const png = test.info().outputPath(`${name}.png`);
      await page.screenshot({ path: png });
      if (process.env['RR_SHOT_PLAYER']) copyFileSync(png, process.env['RR_SHOT_PLAYER']);
      const seen = await look();
      const lines = await page.evaluate(() =>
        [...document.querySelectorAll('.rr-player-lines div, .rr-player-fatal')].map(
          (d) => d.textContent ?? '',
        ),
      );
      const text = `${name} ${JSON.stringify(seen)}`;
      console.log(`[fu4] ${text}`);
      expect(lines).toEqual([]);
      expect(errors).toEqual([]);
      expect(server.notFound).toEqual([]);
      // the first: the edited effect's green, on the left; the second: its own red, on the right
      expect(seen.green.left, text).toBeGreaterThan(200);
      expect(seen.red.right, text).toBeGreaterThan(200);
      expect(seen.green.right, text).toBeLessThan(seen.green.left / 20);
      expect(seen.red.left, text).toBeLessThan(seen.red.right / 20);
      await page.close();
      await decoder.close();
      return seen;
    } finally {
      await server.close();
    }
  };
  try {
    const { editor, page } = app.hook;
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    // the effect file: green instead of the shipped blue
    await client.result('vfx.get', { name: 'freeParticles' });
    const colour = { slowR: 0, slowG: 0.5, slowB: 0, fastR: 0, fastG: 0.5, fastB: 0 };
    const edit = await client.result<VfxApplyApiResult>('vfx.apply', {
      name: 'freeParticles',
      ops: [{ op: 'set', path: ['render', 'out', 'params'], value: colour }],
      label: 'green',
    });
    expect(edit.status, JSON.stringify(edit)).toBe('applied');
    // the scene: the first to the left; a second one to the right, red by its own params
    const { scene } = await client.result<SceneGetResult>('scene.get', { layer: 'authored' });
    const component = scene.entities
      .find((e) => e.id === 'particles')!
      .components.find((c) => c.type === 'particles')!.id;
    const data = ['components', component, 'data'];
    await client.result('params.set', { id: 'vfx.particles.throttle', value: 1 });
    const freeOffset = () => page.evaluate(() => window.__renderRiffStage3!.freeOffset());
    await expect.poll(async () => (await freeOffset()).some((v) => v !== 0)).toBe(true);
    const cam = (await page.evaluate(() => window.__renderRiffStage3!.gameCamera()))!;
    const anchor = await freeOffset();
    const s = 0.5;
    /** Transform that puts a cloud 3 m ahead, `x` metres to the right (entity x world.*). */
    const at = (x: number) => ({
      t: [0, 1, 2].map(
        (k) => cam[12 + k]! - 3 * cam[8 + k]! + x * cam[k]! - s * anchor[k as 0 | 1 | 2],
      ),
      s: [s, s, s],
    });
    const dust = legacyVfxLaneEntity('e-dust', 'free-particles', 'Dust');
    Object.assign(dust.components[0]!.data, {
      throttle: 0.5,
      params: { out: { slowR: 0.5, slowG: 0, slowB: 0, fastR: 0.5, fastG: 0, fastB: 0 } },
    });
    const left = at(-0.7);
    await client.result('scene.apply', {
      ops: [
        { op: 'set', id: 'particles', path: ['transform', 't'], value: left.t },
        { op: 'set', id: 'particles', path: ['transform', 's'], value: left.s },
        { op: 'set', id: 'particles', path: [...data, 'throttle'], value: 0.8 },
        // dimmer: a million additive points in a small cloud would only be white
        {
          op: 'set',
          id: 'particles',
          path: [...data, 'params'],
          value: { out: { opacity: 0.04 } },
        },
        { op: 'add', entities: [{ ...dust, transform: { ...dust.transform, ...at(0.7) } }] },
      ],
      label: 'two clouds',
    });

    const shipped = await exportAndLook('built-in-acceleration');
    await client.result('commands.run', { id: 'editor.save', args: { text: HIGHER } });
    await expect
      .poll(() => readFileSync(join(app.hook.sketchRoot, 'default/acceleration.glsl'), 'utf8'))
      .toBe(HIGHER);
    const applied = await client.result<{ result: { status: string } }>('commands.run', {
      id: 'editor.apply',
      args: { function: 'free-particles.acceleration', text: HIGHER },
    });
    expect(applied.result.status).toBe('applied');
    const higher = await exportAndLook('applied-acceleration');
    // one apply, both lanes
    expect(higher.green.y).toBeLessThan(shipped.green.y - 0.05);
    expect(higher.red.y).toBeLessThan(shipped.red.y - 0.05);

    // VX1b: the red cloud on a copy of the effect with a `Value` that an expression reads: its number
    // alone moves the cloud in the player (a copy is drawn where its entity stands, no anchor)
    const FALL = 'fallingCloud';
    await client.result('vfx.create', { name: FALL, from: 'freeParticles' });
    const lift = (value: number) => ({
      op: 'insert',
      path: ['update'],
      value: { id: 'lift', module: 'Value', range: [-10, 10], params: { value } },
    });
    const fall = { id: 'fall', module: 'Accelerate', params: { accelY: { expr: 'local.lift' } } };
    // VX1c: the green cloud's effect, `freeParticles` itself, gets the same (and a module file)
    writeFileSync(join(app.hook.sketchRoot, 'vfx', 'still.glsl'), STILL);
    const still = { op: 'insert', path: ['update'], value: { id: 'still', module: 'still.glsl' } };
    const vfx = async (ops: object[], own: object[] = []) => {
      for (const [name, all] of [
        [FALL, ops],
        ['freeParticles', [...ops, ...own]],
      ] as const) {
        const r = await client.result<VfxApplyApiResult>('vfx.apply', { name, ops: all });
        expect(r.errors).toEqual([]);
      }
    };
    await vfx([lift(4), { op: 'insert', path: ['update'], value: fall }], [still]);
    const spot = [0, 1, 2].map((k) => cam[12 + k]! - 3 * cam[8 + k]! + 0.7 * cam[k]!);
    await client.result('scene.apply', {
      ops: [
        {
          op: 'set',
          id: 'e-dust',
          path: ['components', 'c-particles', 'data', 'lane'],
          value: FALL,
        },
        { op: 'set', id: 'e-dust', path: ['transform', 't'], value: spot },
        { op: 'set', id: 'e-dust', path: ['transform', 's'], value: [0.2, 0.2, 0.2] },
      ],
      label: 'a value',
    });
    const up = await exportAndLook('value-up');
    expect(existsSync(join(work, 'value-up', 'vfx/still.glsl'))).toBe(true);
    await vfx([{ op: 'set', path: ['update', 'lift', 'params', 'value'], value: -4 }]);
    const down = await exportAndLook('value-down');
    expect(down.red.y).toBeGreaterThan(up.red.y + 0.05);
    expect(down.green.y).toBeGreaterThan(up.green.y + 0.05);
  } finally {
    await browser.close();
    client.socket.destroy();
    await app.close();
    rmSync(apiDir, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  }
});

/** M2e: a material's GLSL with two declared params. */
const TINT = `/* rr-material
{"doc": "One colour.",
 "params": {
   "glow": {"type": "float", "default": 0, "doc": "Added light.", "min": 0},
   "tint": {"type": "vec3", "default": [1, 0, 0], "doc": "Albedo.", "min": 0, "max": 1}}}
*/
Surface surface(Surface s, float glow, vec3 tint) {
    s.albedo = tint;
    s.emissive += tint * glow;
    return s;
}
`;
const BLUE = `Surface surface(Surface s) {
    s.albedo = vec3(0.0, 0.0, 1.0);
    s.emissive = vec3(0.0, 0.0, 0.4);
    return s;
}
`;

/** F4R: an `int` and a `bool` param; red when one of them does not arrive. */
const STEPS = `/* rr-material
{"doc": "Steps.",
 "params": {
   "steps": {"type": "int", "default": 0, "doc": "Quarters of green.", "min": 0, "max": 4},
   "flip": {"type": "bool", "default": false, "doc": "Blue instead of red."}}}
*/
Surface surface(Surface s, int steps, bool flip) {
    s.albedo = flip ? vec3(0.0, float(steps) * 0.25, 1.0) : vec3(1.0, 0.0, 0.0);
    s.emissive = s.albedo * 0.3;
    return s;
}
`;

/** M4X: reads an image it declares. */
const DECAL = `/* rr-material
{"params": {}, "textures": {"decal": {"doc": "The colour.", "colorSpace": "srgb"}}}
*/
Surface surface(Surface s) {
    s.albedo = tex_decal(vUv).rgb;
    return s;
}
`;
const BOX = `float map(vec3 p) {
    vec3 q = abs(p) - 0.5;
    return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0);
}
`;

type Rgb = [number, number, number];
/** The mean colour (0..1) of 5 x 5 pixels of a PNG around each `(u, v)`. */
async function coloursAt(
  decoder: Page,
  png: Buffer,
  at: readonly { u: number; v: number }[],
): Promise<Rgb[]> {
  return decoder.evaluate(
    async ([b64, at]) => {
      const blob = await (await fetch(`data:image/png;base64,${b64}`)).blob();
      const bmp = await createImageBitmap(blob);
      const g = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d')!;
      g.drawImage(bmp, 0, 0);
      return at.map(({ u, v }) => {
        const x = Math.round(u * bmp.width) - 2;
        const y = Math.round(v * bmp.height) - 2;
        const d = g.getImageData(x, y, 5, 5).data;
        const sum: Rgb = [0, 0, 0];
        for (let i = 0; i < d.length; i++) if (i % 4 < 3) sum[i % 4]! += d[i]! / 255;
        return sum.map((c) => c / (d.length / 4)) as Rgb;
      });
    },
    [png.toString('base64'), at] as const,
  );
}

type Uv = { u: number; v: number };

/** The colour (0..1, as encoded) of the output's game view around each point. */
const appColours = (page: Page, at: readonly Uv[]): Promise<Rgb[]> =>
  page.evaluate(async (at) => {
    const { graph } = window.__renderRiffTest!;
    const size = graph.json()!.views.find((v) => v.name === 'game')!.renderSize;
    const bgra = navigator.gpu.getPreferredCanvasFormat().startsWith('bgra');
    const out: number[][] = [];
    for (const { u, v } of at) {
      const x = Math.round(u * size.width) - 2;
      const y = Math.round(v * size.height) - 2;
      const s = await graph.sample('game', 'encoded', { x, y, width: 5, height: 5 });
      const [a, b, c] = s.mean;
      out.push(bgra ? [c, b, a] : [a, b, c]);
    }
    return out as Rgb[];
  }, at);

/**
 * The colours of the exported `site` in Chrome right after the start screen (`settled`: as soon as
 * they pass it, 10 s at most). No console error, no line on the page, no 404. `late`: requests that
 * are answered after 1.5 s.
 */
async function playerColours(
  browser: Browser,
  site: string,
  at: readonly Uv[],
  o: { late: string; settled?: (c: readonly Rgb[]) => boolean },
): Promise<Rgb[]> {
  const server = await serve(site);
  try {
    const player = await browser.newPage({ viewport: { width: 960, height: 540 } });
    const decoder = await browser.newPage();
    const errors: string[] = [];
    player.on('console', (m) => {
      if (m.type() === 'error' || m.text().includes('is not in the export'))
        errors.push(m.text().slice(0, 300));
    });
    player.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`.slice(0, 300)));
    await player.route(o.late, async (r) => {
      await new Promise((done) => setTimeout(done, 1500));
      await r.continue();
    });
    // PL1: a published page plays its own folder, whatever the query says
    await player.goto(`${server.url}?export=elsewhere/`);
    const start = player.locator('.rr-player-start');
    await start.waitFor({ timeout: 30_000 });
    await start.click();
    await start.waitFor({ state: 'detached', timeout: 30_000 });
    const look = async () => coloursAt(decoder, await player.locator('canvas').screenshot(), at);
    let seen = await look();
    for (const t0 = Date.now(); o.settled && !o.settled(seen) && Date.now() - t0 < 10_000;)
      seen = await look();
    await player.screenshot({ path: test.info().outputPath('player.png') });
    const lines = await player.evaluate(() =>
      [...document.querySelectorAll('.rr-player-lines div, .rr-player-fatal')].map(
        (d) => d.textContent ?? '',
      ),
    );
    expect(lines).toEqual([]);
    expect(errors).toEqual([]);
    expect(server.notFound).toEqual([]);
    return seen;
  } finally {
    await server.close();
  }
}

/** Every channel within 0.04. */
function expectNear(seen: readonly Rgb[], want: readonly Rgb[], text: string): void {
  for (const [i, c] of seen.entries())
    for (const k of [0, 1, 2]) expect(Math.abs(c[k]! - want[i]![k]!), text).toBeLessThan(0.04);
}

test('M2e, M4X: material files, also on SDF objects, and images have the same colours in Chrome as in the app', async () => {
  test.setTimeout(300_000);
  const work = mkdtempSync(join(tmpdir(), 'rr-e2e-export-mat-'));
  const playerDir = join(work, 'player');
  const site = join(work, 'site');
  const browser = await launchChrome();
  if (typeof browser === 'string') {
    rmSync(work, { recursive: true, force: true });
    test.skip(true, browser);
    return;
  }
  buildPlayer(playerDir);
  const sketchRoot = seedSketchRoot(join(work, 'project'));
  mkdirSync(join(sketchRoot, 'materials'), { recursive: true });
  const write = (file: string, text: string) =>
    writeFileSync(join(sketchRoot, 'materials', file), text);
  const material = (id: string, rest: object) =>
    write(`${id}.material.json`, JSON.stringify({ version: 1, id, ...rest }));
  write('tint.glsl', TINT);
  write('blue.glsl', BLUE);
  write('steps.glsl', STEPS);
  material('green', { shader: 'tint.glsl', values: { tint: [0, 1, 0], glow: 0.3 } });
  material('blue', { shader: 'blue.glsl' });
  material('default', { values: { color: [1, 0.4, 0], emissive: [0.3, 0.05, 0] } });
  material('steps', { shader: 'steps.glsl', values: { steps: 1, flip: true } });
  material('unused', { shader: 'blue.glsl' });
  for (const folder of ['textures', 'sdf'])
    mkdirSync(join(sketchRoot, folder), { recursive: true });
  const image = join(sketchRoot, 'textures', 'q.png');
  writeFileSync(image, quarters(RED, GREEN_PIXEL, BLUE_PIXEL, YELLOW));
  writeFileSync(join(sketchRoot, 'sdf', 'box.glsl'), BOX);
  write('decal.glsl', DECAL);
  // M4N: leans 45 degrees down
  const normalMap = join(sketchRoot, 'textures', 'n.png');
  writeFileSync(
    normalMap,
    png(8, () => [128, 37, 218]),
  );
  const withImages = (o: object) =>
    material('image', { textures: { color: 'q.png', ...o }, values: { color: [1, 1, 1] } });
  withImages({});
  material('decal', { shader: 'decal.glsl', textures: { decal: 'q.png' } });
  const {
    app,
    client,
    dir: apiDir,
  } = await launchApiApp({ sketchRoot, env: { RENDER_RIFF_PLAYER_DIR: playerDir } });
  try {
    const { editor, page } = app.hook;
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    await expect
      .poll(() => page.evaluate(() => window.__renderRiffStage3!.gameCamera() !== null))
      .toBe(true);
    const cam = (await page.evaluate(() => window.__renderRiffStage3!.gameCamera()))!;
    const place = (x: number, y = 0) =>
      [0, 1, 2].map((k) => cam[12 + k]! - 3 * cam[8 + k]! + x * cam[k]! + y * cam[4 + k]!) as [
        number,
        number,
        number,
      ];
    const meshes = [
      { id: 'green', x: -0.9, data: { material: 'green' } },
      { id: 'magenta', x: -0.3, data: { material: 'green', params: { tint: [1, 0, 1] } } },
      { id: 'blue', x: 0.3, data: { material: 'blue' } },
      { id: 'orange', x: 0.9, data: {} },
      {
        id: 'ball',
        x: 0,
        y: 0.45,
        sub: 'sphere',
        data: { material: 'steps', params: { steps: 3 } },
      },
    ];
    // M4X: boxes that turn a side to the camera, seen right of and below their middle
    const facing = rotQuat(...(decomposeRigid(cam).rotation as [number, number, number, number]));
    const boxes = [
      { id: 'image mesh', x: -0.9, role: 'mesh', data: { material: 'image' } },
      { id: 'sdf', x: -0.3, role: 'sdf', data: { material: 'green' } },
      // changed to `image` below: the pair it had stays out of the export
      { id: 'image sdf', x: 0.3, role: 'sdf', data: { material: 'blue' } },
      { id: 'decal sdf', x: 0.9, role: 'sdf', data: { material: 'decal' } },
    ] as const;
    const seenAt = (x: number) =>
      place(x + 0.08, -0.53).map((v, k) => v + 0.175 * cam[8 + k]!) as [number, number, number];
    // nothing that moves in front of them
    const { scene } = await client.result<SceneGetResult>('scene.get', { layer: 'authored' });
    const moving = scene.entities.filter((e) => e.components.some((c) => c.type === 'particles'));
    await client.result('scene.apply', {
      ops: [
        ...moving.map((e) => ({ op: 'remove', id: e.id })),
        {
          op: 'add',
          entities: [
            ...meshes.map((c) =>
              testEntity({
                id: c.id,
                name: c.id,
                parent: null,
                transform: { t: place(c.x, c.y), r: rot(), s: [0.35, 0.35, 0.35] },
                role: 'mesh',
                sub: c.sub ?? 'cube',
                data: c.data,
                components: [],
              }),
            ),
            ...boxes.map((c) =>
              testEntity({
                ...{ id: c.id, name: c.id, parent: null, components: [] },
                transform: { t: place(c.x, -0.45), r: facing, s: [0.35, 0.35, 0.35] },
                ...(c.role === 'mesh'
                  ? { role: 'mesh', sub: 'cube', data: c.data }
                  : {
                      role: 'sdf',
                      data: { map: 'box.glsl', size: [0.55, 0.55, 0.55], ...c.data },
                    }),
              }),
            ),
          ],
        },
      ],
      label: 'meshes',
    });
    const at = await page.evaluate(
      (ws) =>
        ws.map((w) => {
          const p = window.__renderRiffStage3!.project(w, 'game')!;
          return { u: p.u, v: p.v };
        }),
      [...meshes.map((c) => place(c.x, c.y)), ...boxes.map((c) => seenAt(c.x))],
    );
    const inApp = () => appColours(page, at);
    /** The strongest and the weakest channel. */
    const hue = (c: Rgb) =>
      `${'rgb'[c.indexOf(Math.max(...c))]!}${'rgb'[c.indexOf(Math.min(...c))]!}`;
    await expect
      .poll(
        async () => (await inApp()).map((c, i) => (i === 1 || i === 5 ? hue(c)[1] : hue(c)[0])),
        { timeout: 30_000 },
      )
      // the image's bottom right quarter on the mesh (yellow), its top left one on the SDF objects
      .toEqual(['g', 'g', 'b', 'r', 'b', 'b', 'g', 'b', 'r']);
    const sdf = boxes[2];
    const component = testEntity({ id: sdf.id, name: sdf.id, role: 'sdf', data: {} })
      .components[0]!;
    await client.result('scene.apply', {
      ops: [
        {
          ...{ op: 'set', id: sdf.id, value: 'image' },
          path: ['components', component.id, 'data', 'material'],
        },
      ],
      label: 'image',
    });
    await expect.poll(async () => hue((await inApp())[7]!)[0], { timeout: 15_000 }).toBe('r');

    // M4N: a normal map changes the light on the mesh and on the SDF object
    const flatSeen = await inApp();
    withImages({ normal: 'n.png' });
    const lean = async () => {
      const now = await inApp();
      return Math.min(...[5, 7].map((i) => Math.max(...now[i]!.map((c, k) => Math.abs(c - flatSeen[i]![k]!))))); // prettier-ignore
    };
    await expect.poll(lean, { timeout: 15_000 }).toBeGreaterThan(0.08);

    const report = await client.result<Report>('export.run', { dir: site });
    expect(report.ok, JSON.stringify(report.problems)).toBe(true);
    const appSeen = await inApp();
    const manifest = JSON.parse(readFileSync(join(site, 'export.json'), 'utf8')) as ExportJson;
    expect(
      manifest.files.filter((f) => f.path.startsWith('materials/')).map((f) => f.path),
    ).toEqual([
      'materials/blue.glsl',
      'materials/blue.material.json',
      'materials/decal.glsl',
      'materials/decal.material.json',
      'materials/default.material.json',
      'materials/green.material.json',
      'materials/image.material.json',
      'materials/steps.glsl',
      'materials/steps.material.json',
      'materials/tint.glsl',
    ]);
    expect(manifest.files.filter((f) => f.kind === 'texture')).toMatchObject([
      { path: 'textures/n.png', bytes: readFileSync(normalMap).length },
      { path: 'textures/q.png', bytes: readFileSync(image).length },
    ]);
    expect(readFileSync(join(site, 'textures', 'q.png'))).toEqual(readFileSync(image));
    // every variant the player asks for, and no other
    const { table } = JSON.parse(readFileSync(join(site, 'shaders.json'), 'utf8')) as {
      table: Record<string, TableEntry>;
    };
    const ids = Object.values(table).map((e) => e.id);
    expect(ids.filter((id) => /^(tex:|sdfMaterial:|map$|material\.)/.test(id)).sort()).toEqual([
      ...['map', 'material.blue', 'material.steps', 'material.tint', 'sdfMaterial:box:tint'],
      ...['tex:map', 'tex:material.decal', 'tex:sdfMaterial:box:decal'],
    ]);

    // the GLSL arrives late: the start screen waits for it
    const seen = await playerColours(browser, site, at, { late: '**/materials/tint.glsl' });
    const text = `app ${JSON.stringify(appSeen)} player ${JSON.stringify(seen)}`;
    console.log(`[m2e] ${text}`);
    expectNear(seen, appSeen, text);

    // M4X: an image that is not in the folder is named on the page, instead of a start
    rmSync(join(site, 'textures', 'q.png'));
    const server = await serve(site);
    try {
      const player = await browser.newPage();
      await player.goto(server.url);
      await expect(player.locator('.rr-player-fatal')).toContainText('textures/q.png', {
        timeout: 30_000,
      });
      expect(await player.locator('.rr-player-start').count()).toBe(0);
    } finally {
      await server.close();
    }
    // and one that is no image stops the export
    writeFileSync(image, 'not an image');
    await expect
      .poll(async () => (await client.result<Report>('export.check', {})).problems.missing, {
        timeout: 15_000,
      })
      .toEqual([
        {
          element: expect.stringMatching(/^material "(image|decal)"$/),
          path: 'textures/q.png',
          message: 'is not an image that can be read',
        },
        expect.objectContaining({ path: 'textures/q.png' }),
      ]);
  } finally {
    await browser.close();
    client.socket.destroy();
    await app.close();
    rmSync(apiDir, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  }
});

/** G5P7: two colours side by side, from the pass's params; the picture before it at the top and bottom. */
const PAINT = `/* rr-post
{"doc": "Two colours.",
 "params": {
   "left":  {"type": "vec3", "default": [0, 0, 0], "doc": "Linear RGB of the left half."},
   "right": {"type": "vec3", "default": [0.2, 0.1, 0.6], "doc": "Linear RGB of the right half."}}}
*/
vec3 post(vec3 color, vec2 uv, vec3 left, vec3 right) {
    if (abs(uv.y - 0.5) > 0.35) return color;
    return uv.x < 0.5 ? left : right;
}
`;
/** Red rises to 1 from the picture's: only a pass that sees its last frame gets there. */
const RISE = `/* rr-post
{"doc": "Red rises to 1.", "reads": ["prev"]}
*/
vec3 post(vec3 color, vec2 uv) {
    return vec3(min(rrPrevLod(uv, 0.0).r + 0.02, 1.0), color.gb);
}
`;
/** Before bloom: what the chain makes of it is seen where `PAINT` lets the picture through. */
const GREEN = 'vec3 post(vec3 color, vec2 uv) { return vec3(0.0, 0.5, 0.0); }\n';
const BLACK = 'vec3 post(vec3 color, vec2 uv) { return vec3(0.0); }\n';
/** PL1: `post.grade`: a colour at the right end; the picture elsewhere. */
const GRADE = `vec3 grade(vec3 color, vec2 uv) {
    return uv.x > 0.9 ? vec3(0.0, 0.1, 0.5) : color;
}
`;
/** PL1: `post.fullpass`: a colour at the bottom; the picture elsewhere. */
const FULL_PASS = `void main() {
    outColor = vec4(vUv.y > 0.9 ? vec3(0.0, 0.6, 0.3) : rrSceneLod(vUv, 0.0).rgb, 1.0);
}
`;

test('G5P7: post passes have the same colours in Chrome as in the app; an unsaved shader stops the export', async () => {
  test.setTimeout(300_000);
  const work = mkdtempSync(join(tmpdir(), 'rr-e2e-export-post-'));
  const playerDir = join(work, 'player');
  const site = join(work, 'site');
  const browser = await launchChrome();
  if (typeof browser === 'string') {
    rmSync(work, { recursive: true, force: true });
    test.skip(true, browser);
    return;
  }
  buildPlayer(playerDir);
  const sketchRoot = seedSketchRoot(join(work, 'project'));
  mkdirSync(join(sketchRoot, 'post'), { recursive: true });
  const write = (file: string, text: string) => writeFileSync(join(sketchRoot, 'post', file), text);
  const pass = (id: string, rest: object) =>
    write(`${id}.post.json`, JSON.stringify({ version: 1, id, shader: `${id}.glsl`, ...rest }));
  write('paint.glsl', PAINT);
  write('rise.glsl', RISE);
  write('green.glsl', GREEN);
  write('black.glsl', BLACK);
  write('grade-mine.glsl', GRADE);
  write('fullpass.glsl', FULL_PASS);
  const settings = { functionFiles: { 'post.grade': 'post/grade-mine.glsl' } };
  writeFileSync(
    join(sketchRoot, 'project.json'),
    JSON.stringify({ kind: 'render-riff.project', version: 1, project: { name: 'own', settings } }),
  );
  pass('green', { point: 'beforeBloom' });
  pass('paint', { point: 'afterTonemap', values: { left: [0.1, 0.5, 0.2] } });
  pass('rise', { point: 'final', priority: 2 });
  pass('black', { point: 'final', priority: 9, enabled: false });
  const {
    app,
    client,
    dir: apiDir,
  } = await launchApiApp({ sketchRoot, env: { RENDER_RIFF_PLAYER_DIR: playerDir } });
  try {
    const { editor, page } = app.hook;
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    // the view is in the graph from its first frame on
    await page.waitForFunction(
      () => window.__renderRiffTest!.graph.json()?.views.some((v) => v.name === 'game'),
      null,
      { timeout: 30_000 },
    );
    const at = [
      { u: 0.25, v: 0.5 },
      { u: 0.75, v: 0.5 },
      { u: 0.5, v: 0.1 }, // green, through bloom and the tone curve
      { u: 0.95, v: 0.1 }, // `GRADE`
      { u: 0.5, v: 0.95 }, // `FULL_PASS`
    ];
    const srgb = (x: number) => (x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055);
    const want = [
      [1, 0.5, 0.2],
      [1, 0.1, 0.6],
    ].map((c) => c.map(srgb) as Rgb);
    /** `GRADE` and `FULL_PASS` (their red is `RISE`'s). */
    const own = [
      [0.1, 0.5],
      [0.6, 0.3],
    ].map((c) => c.map(srgb));
    const nearOwn = (seen: readonly Rgb[]) =>
      own.every((c, i) => c.every((x, k) => Math.abs(x - seen[3 + i]![1 + k]!) < 0.04));
    const near = (seen: readonly Rgb[]) =>
      nearOwn(seen) &&
      want.every((c, i) => c.every((x, k) => Math.abs(x - seen[i]![k]!) < 0.04)) &&
      seen[2]![0] > 0.96 &&
      seen[2]![1] - seen[2]![2] > 0.3;
    const apply = async (fn: string, text: string) => {
      const r = await client.result<{ result: { status: string } }>('commands.run', {
        id: 'editor.apply',
        args: { function: fn, text },
      });
      expect(r.result.status).toBe('applied');
    };
    await apply('post.grade', GRADE);
    await apply('post.fullpass', FULL_PASS);
    // FP1: the full pass is switched on in the volume, so the scene file and the export have it
    const role = (key: string) => rolePathOf('postProcess', 'fullpass', key);
    await client.result('scene.apply', {
      ops: [
        { op: 'set', id: 'post-process', path: role('enabled'), value: true },
        { op: 'set', id: 'post-process', path: role('mode'), value: 'post' },
      ],
    });
    await expect.poll(async () => near(await appColours(page, at)), { timeout: 60_000 }).toBe(true);
    // what the Render Graph panel shows too
    const graph = await client.result<GraphGetResult>('graph.get', {});
    const black = graph.passes.find((p) => p.name === 'post:black')!;
    expect(black.enabled).toBe(false);
    expect(black.source).toMatchObject({
      functions: ['post.black'],
      files: ['post/black.post.json'],
    });

    // applied, not saved: the file is not what the output runs
    await apply('post.paint', PAINT.replace('? left : right', '? right : left'));
    const stopped = await client.result<Report>('export.run', { dir: site });
    expect(stopped.ok).toBe(false);
    expect(stopped.problems['shaders']).toEqual([
      { element: 'function post.paint', message: expect.stringContaining('post/paint.glsl') },
    ]);
    expect(existsSync(site)).toBe(false);
    await apply('post.paint', PAINT);

    // G5R: a shader renamed on disk leaves nothing behind that stops the export
    renameSync(join(sketchRoot, 'post/rise.glsl'), join(sketchRoot, 'post/lift.glsl'));
    pass('rise', { point: 'final', priority: 2, shader: 'lift.glsl' });
    await expect
      .poll(async () => {
        const g = await client.result<GraphGetResult>('graph.get', {});
        return g.passes.find((p) => p.name === 'post:rise')?.source;
      })
      .toMatchObject({ functions: ['post.lift'] });

    const report = await client.result<Report>('export.run', { dir: site });
    expect(report.ok, JSON.stringify(report.problems)).toBe(true);
    await expect.poll(async () => near(await appColours(page, at))).toBe(true);
    const inApp = await appColours(page, at);
    const manifest = JSON.parse(readFileSync(join(site, 'export.json'), 'utf8')) as ExportJson;
    const exported = manifest.files.filter((f) => /^post\/(?!fullpass)/.test(f.path));
    expect(exported.map((f) => f.path)).toEqual([
      'post/black.glsl',
      'post/black.post.json',
      'post/grade-mine.glsl',
      'post/green.glsl',
      'post/green.post.json',
      'post/lift.glsl',
      'post/paint.glsl',
      'post/paint.post.json',
      'post/rise.post.json',
    ]);

    const shots: (readonly Rgb[])[] = [];
    const seen = await playerColours(browser, site, at, {
      late: '**/post/{paint,grade-mine,fullpass}.glsl',
      settled: (c) => {
        shots.push(c);
        return near(c);
      },
    });
    const text = `app ${JSON.stringify(inApp)} player ${JSON.stringify(seen)}`;
    console.log(`[g5p7] ${text}`);
    // PL1: from the first look on, never the picture without them
    expect(nearOwn(shots[0]!), `first look ${JSON.stringify(shots[0]!.slice(3))}`).toBe(true);
    expectNear(seen.slice(0, 2), want, text);
    expectNear(seen, inApp, text);
  } finally {
    await browser.close();
    client.socket.destroy();
    await app.close();
    rmSync(apiDir, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  }
});
