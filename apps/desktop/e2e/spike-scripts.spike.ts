// SPIKE SB01 driver (decision 0022 E): project TypeScript scripts imported into the output window
// over a privileged scheme. Not part of the e2e check (matches *.spike.ts, run by
// playwright.spike.config.ts only). Build + run:
//   cd apps/desktop
//   VITE_SPIKE_SCRIPTS=1 npx electron-vite build --mode e2e --outDir out/spike-sb01
//   RENDER_RIFF_BACKGROUND=1 npx playwright test -c playwright.spike.config.ts spike-scripts
// Every result is a `[SB01] <name> <json>` line. The CSP variants patch the BUILT index.html of
// out/spike-sb01 (restored afterwards); the source index.html is never changed.
// Findings: docs/references/scripts-loading-spike.md.
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { electronBgExecutable } from '../../../scripts/electron-bg.mjs';
import { e2eLaunchEnv } from '../../../scripts/e2e-launch.mjs';

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(appDir, 'out/spike-sb01');
const MAIN = join(OUT, 'main/index.js');
const HTML = join(OUT, 'renderer/index.html');
const S = 'rr-script';

type Driver = {
  load(url: string): Promise<unknown>;
  run(url: string, name: string, frames: number): Promise<unknown>;
  origin(): string;
};
declare global {
  interface Window {
    __sb01Spike?: Driver;
  }
}

const log = (name: string, v: unknown) => console.log(`[SB01] ${name} ${JSON.stringify(v)}`);

// --- the project's scripts -------------------------------------------------------------------
const SPIN = (version: number) => `import { defineComponent, prop } from 'render-riff';
import type { PropsSchema } from 'render-riff';
import { lerp } from 'render-riff/math';
import { K } from './util';
export const VERSION: number = ${version};
export const usedDefine = defineComponent;
type State = { angle: number };
const schema: PropsSchema = { speed: prop.number({ default: 90 }) };
export const Spin = defineComponent({
  id: 'spin',
  props: schema,
  state: (): State => ({ angle: 0 }),
  update(self: { props: { speed: number }; state: State }, ctx: { dt: number }): void {
    self.state.angle += lerp(0, self.props.speed * K, 1) * ctx.dt;
  },
});
`;
const UTIL = (k: number) => `export const K: number = ${k};\n`;
const BOOM = `import { defineComponent } from 'render-riff';
type Self = { state: { n: number } };
export const Boom = defineComponent({
  id: 'boom',
  update(self: Self): void {
    if (self) throw new Error('boom in update');
  },
});
`;
// the import on line 1 is rewritten ('./util' -> './util.ts'): the throw after it on the same line
const TOP = `import { K } from './util'; if (K > 0) throw new Error('top-level');\n`;
const ENUM = `export const a: number = 1;\nenum E { A }\nexport const b = E.A;\n`;
const SYNTAX = `export const a = 1;\nexport const b = ;\n`;
const NPM = `import lodash from 'lodash';\nexport const x = lodash;\n`;

function makeProject(): string {
  const root = mkdtempSync(join(tmpdir(), 'rr-sb01-proj-'));
  mkdirSync(join(root, 'scripts', 'sub'), { recursive: true });
  const w = (p: string, s: string) => writeFileSync(join(root, 'scripts', p), s);
  w('spin.ts', SPIN(1));
  w('util.ts', UTIL(2));
  w('boom.ts', BOOM);
  w('top.ts', TOP);
  w('enum.ts', ENUM);
  w('syntax.ts', SYNTAX);
  w('npm.ts', NPM);
  w('sub/deep.ts', `import { K } from '../util';\nexport const deep: number = K * 10;\n`);
  return root;
}

// --- CSP variants of the built page ----------------------------------------------------------
const original = readFileSync(HTML, 'utf8');
const withScheme = original.replace("script-src 'self'", `script-src 'self' ${S}:`);
test.afterAll(() => writeFileSync(HTML, original));

async function launch(project: string, extraEnv: Record<string, string> = {}) {
  const userData = mkdtempSync(join(tmpdir(), 'rr-sb01-ud-'));
  const app = await electron.launch({
    args: [MAIN, `--user-data-dir=${userData}`],
    cwd: appDir,
    executablePath: electronBgExecutable({ quiet: true }) ?? undefined,
    env: {
      ...process.env,
      ...e2eLaunchEnv(appDir),
      RENDER_RIFF_BACKGROUND: '1',
      RENDER_RIFF_E2E: '1',
      RENDER_RIFF_SPIKE_SCRIPTS: '1',
      RENDER_RIFF_SKETCH_ROOT: project,
      ...extraEnv,
    } as Record<string, string>,
  });
  const mainLog: string[] = [];
  app.process().stdout?.on('data', (d: Buffer) => {
    for (const l of String(d).split('\n')) if (l.includes('[sb01]')) mainLog.push(l);
  });
  return { app, userData, mainLog };
}

async function pageOf(app: ElectronApplication, role: string, needDriver: boolean): Promise<Page> {
  for (let i = 0; i < 300; i++) {
    for (const p of app.windows().filter((w) => w.url().includes(`role=${role}`))) {
      try {
        if (!needDriver || (await p.evaluate(() => window.__sb01Spike !== undefined))) return p;
      } catch {
        /* navigating */
      }
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`no ${role} window`);
}

type Console = { type: string; text: string; url: string; line: number; col: number };
function consoleOf(p: Page): Console[] {
  const out: Console[] = [];
  p.on('console', (m) => {
    const loc = m.location();
    out.push({
      type: m.type(),
      text: m.text().slice(0, 300),
      url: loc.url,
      line: loc.lineNumber,
      col: loc.columnNumber,
    });
  });
  return out;
}

const load = (p: Page, url: string) => p.evaluate((u) => window.__sb01Spike!.load(u), url);
const run = (p: Page, url: string, name: string, frames = 60) =>
  p.evaluate(([u, n, f]) => window.__sb01Spike!.run(u, n, f), [url, name, frames] as const);

async function close(app: ElectronApplication, userData: string) {
  await app.close();
  rmSync(userData, { recursive: true, force: true });
}

test.describe.configure({ mode: 'serial' });

test('A: file:// origin, CSP unchanged (script-src self)', async () => {
  writeFileSync(HTML, original);
  const project = makeProject();
  const { app, userData, mainLog } = await launch(project);
  try {
    const out = await pageOf(app, 'output', true);
    const cons = consoleOf(out);
    log('A.origin', { origin: await out.evaluate(() => window.__sb01Spike!.origin()) });
    log(
      'A.versions',
      await app.evaluate(() => {
        const v = (
          globalThis as unknown as { __sb01Main: { versions(): Record<string, string> } }
        ).__sb01Main.versions();
        return { node: v['node'], electron: v['electron'], chrome: v['chrome'] };
      }),
    );
    log('A.import', await load(out, `${S}://g1/scripts/util.ts`));
    await out.waitForTimeout(300);
    log(
      'A.console',
      cons.filter((c) => c.type === 'error' || c.text.includes('Content Security')),
    );
    log('A.mainLog', mainLog);
  } finally {
    await close(app, userData);
    rmSync(project, { recursive: true, force: true });
  }
});

test('B: file:// origin, CSP + rr-script:', async () => {
  writeFileSync(HTML, withScheme);
  const project = makeProject();
  const { app, userData, mainLog } = await launch(project);
  try {
    const out = await pageOf(app, 'output', true);
    const cons = consoleOf(out);
    log('B.origin', { origin: await out.evaluate(() => window.__sb01Spike!.origin()) });

    // 1. the component runs (render-riff + render-riff/math + ./util)
    const r1 = await run(out, `${S}://g1/scripts/spin.ts`, 'Spin', 60);
    log('B.run.g1', r1);
    expect((r1 as { ok: boolean }).ok).toBe(true);
    log('B.load.g1', await load(out, `${S}://g1/scripts/spin.ts`));
    log('B.load.deep', await load(out, `${S}://g1/scripts/sub/deep.ts`));

    // 2. generation in the path: same URL = cached module, new generation = re-evaluated
    writeFileSync(join(project, 'scripts', 'spin.ts'), SPIN(2));
    writeFileSync(join(project, 'scripts', 'util.ts'), UTIL(3));
    log('B.load.g1.again', await load(out, `${S}://g1/scripts/spin.ts`));
    log('B.run.g2', await run(out, `${S}://g2/scripts/spin.ts`, 'Spin', 60));
    log('B.load.g2.deep', await load(out, `${S}://g2/scripts/sub/deep.ts`));

    // 3. errors: hook throw, top-level throw (column after a rewritten specifier), strip errors,
    // a Chromium-side syntax error (raw/), an npm import, a missing file, a path escape
    log('B.err.hook', await run(out, `${S}://g1/scripts/boom.ts`, 'Boom', 1));
    log('B.err.top', {
      expectedSourceCol: TOP.indexOf('new Error') + 1,
      r: await load(out, `${S}://g1/scripts/top.ts`),
    });
    log('B.err.enum', await load(out, `${S}://g1/scripts/enum.ts`));
    log('B.err.syntax.strip', await load(out, `${S}://g1/scripts/syntax.ts`));
    log('B.err.syntax.raw', await load(out, `${S}://g1/raw/syntax.ts`));
    log('B.err.npm', await load(out, `${S}://g1/scripts/npm.ts`));
    log('B.err.missing', await load(out, `${S}://g1/scripts/nope.ts`));
    log('B.err.escape', await load(out, `${S}://g1/scripts/..%2f..%2fetc/passwd`));
    await out.waitForTimeout(300);
    log(
      'B.console',
      cons.filter((c) => c.type === 'error' || c.type === 'warning'),
    );

    // 4. the editor window shares the CSP: it can reach the scheme, the API shim refuses
    const editor = await pageOf(app, 'editor', false);
    log(
      'B.editor.api',
      await editor.evaluate(async (u) => {
        try {
          await import(/* @vite-ignore */ u);
          return { ok: true };
        } catch (e) {
          return { ok: false, message: String(e) };
        }
      }, `${S}://api/render-riff.js`),
    );
    log('B.mainLog', mainLog);
    log(
      'B.served',
      await app.evaluate(() =>
        (globalThis as unknown as { __sb01Main: { served(): string[] } }).__sb01Main.served(),
      ),
    );
  } finally {
    await close(app, userData);
    rmSync(project, { recursive: true, force: true });
  }
});

test('C: http://localhost origin (dev-like), CSP + rr-script:', async () => {
  // the dev server's origin: serve the built renderer over http like `electron-vite dev` does
  const root = join(OUT, 'renderer');
  const types: Record<string, string> = {
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.wasm': 'application/wasm',
    '.json': 'application/json',
  };
  const server: Server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    const file = join(root, path === '/' ? 'index.html' : path);
    try {
      const body = file === HTML ? withScheme : readFileSync(file);
      res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((r) => server.listen(0, 'localhost', r));
  const port = (server.address() as { port: number }).port;
  writeFileSync(HTML, original);
  const project = makeProject();
  const { app, userData } = await launch(project, {
    ELECTRON_RENDERER_URL: `http://localhost:${port}/`,
  });
  try {
    const out = await pageOf(app, 'output', true);
    log('C.origin', { origin: await out.evaluate(() => window.__sb01Spike!.origin()) });
    const r = await run(out, `${S}://g1/scripts/spin.ts`, 'Spin', 60);
    log('C.run.g1', r);
    expect((r as { ok: boolean }).ok).toBe(true);
    log('C.err.hook', await run(out, `${S}://g1/scripts/boom.ts`, 'Boom', 1));
  } finally {
    await close(app, userData);
    server.close();
    rmSync(project, { recursive: true, force: true });
  }
});

test('D: stripTypeScriptTypes error format inside Electron main', async () => {
  const project = makeProject();
  const { app, userData } = await launch(project);
  try {
    log(
      'D.stack',
      await app.evaluate(() => {
        const m = process.getBuiltinModule('node:module') as typeof import('node:module');
        const out: string[] = [];
        for (const src of [
          'export const a: number = 1;\nenum E { A }\n',
          'export const a = 1;\nexport const b = ;\n',
        ]) {
          try {
            m.stripTypeScriptTypes(src);
          } catch (e) {
            out.push(
              String((e as Error).stack)
                .split('\n')
                .slice(0, 4)
                .join('\n'),
            );
          }
        }
        return out;
      }),
    );
  } finally {
    await close(app, userData);
    rmSync(project, { recursive: true, force: true });
  }
});
