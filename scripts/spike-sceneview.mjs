// node scripts/spike-sceneview.mjs [--seconds 20] [--warmup 4] [--rows base,mon,bmp,...] [--no-build]
// Spike SC07: how to show the scene view inside an editor dock tab (decision 0014 addendum Q16).
// Runs the built e2e app (test hooks on) in background mode through the LSUIElement Electron copy
// (never focuses anything), stage 3 open, the demo clip looping, PointCloud + Voxels + Trails at
// Throttle 1, 1080p, and measures one configuration (row) after another:
//
//   base   no scene view (reference)
//   mon    today: the scene monitor window (window.open child of the output page; candidate 2's
//          render cost: the tracking window draws exactly this)
//   track  candidate 2: the monitor window parented to the editor, setBounds steps (latency from
//          main's setBounds to the first scene frame rendered at the new size)
//   bmp    candidate 1: scene view drawn into a hidden 960x540 canvas in the output page,
//          createImageBitmap(canvas) after each scene frame, transferred over a MessagePort
//          (sent over the editor link) to the editor, shown with a `bitmaprenderer` canvas
//   clone  candidate 1, the same ImageBitmap posted without a transfer list (structured clone)
//   vf     candidate 1 with VideoFrame(canvas) transferred (feasibility only, S401 saw messageerror)
//   gpu2   candidate 3: the editor creates its own GPUDevice and draws 2000 instanced cubes into a
//          960x540 canvas every other rAF (no particles / capture / user shaders)
//   osr    candidate 4: the output page opens an offscreen (OSR, useSharedTexture) child window,
//          the scene view draws into it, main forwards each `paint` texture with
//          sharedTexture.importSharedTexture + sendSharedTexture to the editor. Result (SC07): the
//          about:blank child never gets a viewport (innerWidth 0) and never paints, so the editor
//          side (a preload `sharedTexture.setSharedTextureReceiver` that posts the VideoFrame to
//          the page as `sc07-osr-frame`) was dropped from the app; the row only shows the failure
//   osrctl control for osr: an OSR window main creates itself (own process): does `paint` fire
//
// Per row: output frame interval (distinct rAF timestamps), frame span (submit ->
// onSubmittedWorkDone, as measure-budget.mjs), per-process CPU % and working set
// (app.getAppMetrics), and the candidate's own numbers (latency output frame -> editor receive /
// editor next rAF after the draw, drops, pixel check). Prints JSON lines `[SC07] <row> <json>` and
// writes out/measure/sc07-<stamp>.json. The report is .harness/state/reports/SC07.md.
// The app-side handles are test-build only: renderer/src/spike/scene-tab-probe.ts (output),
// host/engine-port.ts (raw port on window.__renderRiffRawEnginePort).
/* global window, document, performance, setTimeout, requestAnimationFrame, createImageBitmap,
   GPUQueue, MessageChannel, VideoFrame, OffscreenCanvas, navigator, GPUBufferUsage,
   GPUTextureUsage -- used inside page.evaluate (browser context) */
import console from 'node:console';
import { Buffer } from 'node:buffer';
import process from 'node:process';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { register } from 'tsx/esm/api';
import { _electron as electron } from '@playwright/test';
import { electronBgExecutable } from './electron-bg.mjs';

const root = resolve(import.meta.dirname, '..');
const appDir = join(root, 'apps', 'desktop');
const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const seconds = Number(opt('--seconds', 20));
const warmup = Number(opt('--warmup', 4));
const wantRows = opt('--rows', 'base,mon,track,bmp,clone,vf,gpu2,osr').split(',');
const W = 960;
const H = 540;

if (!flag('--no-build')) {
  console.log('[SC07] building the e2e app (test hooks on)');
  execFileSync('npm', ['run', 'build:e2e', '-w', '@render-riff/desktop', '--silent'], {
    cwd: root,
    stdio: 'ignore',
  });
}

const userData = mkdtempSync(join(tmpdir(), 'render-riff-sc07-'));
mkdirSync(join(userData, 'recordings'), { recursive: true });
register();
// a temp copy of sketches/: the app autosaves scenes / VFX sources into its sketch root, and the
// repo tree must not change (run-check.sh fails the e2e check on any change under sketches/)
const { seedSketchRoot } = await import('../apps/desktop/e2e/sketch-root.ts');
const sketchRoot = seedSketchRoot(mkdtempSync(join(tmpdir(), 'render-riff-sc07-sketches-')));
const { generateDemoClip } = await import('../packages/frame-format/tools/demo-clip.ts');
writeFileSync(join(userData, 'recordings', 'demo.rrclip'), await generateDemoClip());

const stats = (xs) => {
  const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (s.length === 0) return { n: 0, median: null, p95: null, max: null };
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  const r = (v) => Math.round(v * 100) / 100;
  return { n: s.length, median: r(q(0.5)), p95: r(q(0.95)), max: r(s[s.length - 1]) };
};

const pngDir = join(root, 'out', 'measure');
const savePng = (id, bytes) => {
  if (!Array.isArray(bytes)) return null;
  mkdirSync(pngDir, { recursive: true });
  const f = join(pngDir, `sc07-${id}.png`);
  writeFileSync(f, Buffer.from(bytes));
  return f;
};

// ---- output page probe (as measure-budget.mjs): rAF ticks + submit -> GPU done ----
function installProbe(page) {
  return page.evaluate(() => {
    if (window.__sc07Probe) return;
    const p = { ticks: [], frames: [], tickTs: 0, tickIdx: -1, inTick: false, last: null };
    const origRaf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) =>
      origRaf((ts) => {
        if (ts !== p.tickTs) {
          p.tickTs = ts;
          p.tickIdx++;
          p.ticks.push(ts);
        }
        p.inTick = true;
        try {
          cb(ts);
        } finally {
          p.inTick = false;
        }
      });
    const origDone = GPUQueue.prototype.onSubmittedWorkDone;
    GPUQueue.prototype.onSubmittedWorkDone = function () {
      const promise = origDone.call(this);
      if (p.inTick) {
        const t0 = performance.now();
        const rec = { tick: p.tickIdx, span: null };
        if (p.last && p.last.tick === rec.tick) p.frames.splice(p.frames.indexOf(p.last), 1);
        p.last = rec;
        p.frames.push(rec);
        void promise.then(() => (rec.span = performance.now() - t0));
      }
      return promise;
    };
    window.__sc07Probe = p;
  });
}

async function sample(page, ms) {
  return page.evaluate(async (d) => {
    const p = window.__sc07Probe;
    p.ticks.length = 0;
    p.frames.length = 0;
    p.last = null;
    await new Promise((r) => setTimeout(r, d));
    return {
      intervals: p.ticks.slice(1).map((t, i) => t - p.ticks[i]),
      spans: p.frames.filter((f) => f.span != null).map((f) => f.span),
    };
  }, ms);
}

async function appWindows(app) {
  const role = (w, r) => new RegExp(`[?&]role=${r}\\b`).test(w.url());
  for (let t0 = Date.now(); Date.now() - t0 < 90000;) {
    const page = app.windows().find((w) => role(w, 'output'));
    const editor = app.windows().find((w) => role(w, 'editor'));
    if (page && editor) return { page, editor };
    await app.waitForEvent('window', { timeout: 1000 }).catch(() => {});
  }
  throw new Error('app windows (output + editor) not found');
}

/** pid -> role, and per-process CPU % since the previous call + working set (MB). */
async function processInfo(app) {
  return app.evaluate(({ app: a, BrowserWindow }) => {
    const roles = {};
    for (const w of BrowserWindow.getAllWindows()) {
      const url = w.webContents.getURL();
      const r = /role=(output|editor)/.exec(url)?.[1] ?? `child:${w.getTitle()}`;
      roles[w.webContents.getOSProcessId()] ??= r;
    }
    return a.getAppMetrics().map((m) => ({
      pid: m.pid,
      type: m.type,
      role: m.type === 'Tab' ? (roles[m.pid] ?? 'tab') : m.type,
      cpu: Math.round(m.cpu.percentCPUUsage * 10) / 10,
      memMB: Math.round(m.memory.workingSetSize / 1024),
    }));
  });
}

// ---- in-page code -----------------------------------------------------------------------

/** EDITOR: a fixed 960x540 CSS "tab" box with a canvas, and the receiver of candidate 1 / 4. */
function editorReceiver({ mode, w, h }) {
  const old = window.__sc07e;
  old?.dispose();
  const st = { mode, recv: 0, lat: [], latShown: [], means: [], lit: [], msgErr: 0, offset: 0 };
  const box = document.createElement('div');
  box.dataset['sc07'] = 'tab';
  box.style.cssText = 'position:fixed;right:0;bottom:0;width:960px;height:540px;z-index:99;';
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.style.cssText = 'width:100%;height:100%;display:block;background:#000;';
  box.appendChild(canvas);
  document.body.appendChild(box);
  const ctx = mode === 'osr' ? canvas.getContext('2d') : canvas.getContext('bitmaprenderer');
  const probe = new OffscreenCanvas(32, 18).getContext('2d', { willReadFrequently: true });
  const now = () => performance.timeOrigin + performance.now();
  const check = (src) => {
    probe.drawImage(src, 0, 0, 32, 18);
    const d = probe.getImageData(0, 0, 32, 18).data;
    let s = 0;
    let lit = 0;
    for (let i = 0; i < d.length; i += 4) {
      s += d[i] + d[i + 1] + d[i + 2];
      if (d[i] + d[i + 1] + d[i + 2] > 30) lit++;
    }
    st.means.push(s / ((d.length / 4) * 3));
    st.lit.push(lit / (d.length / 4));
  };
  const shown = (t0) => requestAnimationFrame(() => st.latShown.push(now() - t0 - st.offset));
  let port = null;
  const onFrame = (e) => {
    const m = e.data;
    if (m.ping) {
      port.postMessage({ pong: m.ping, te: now() });
      return;
    }
    const t2 = now();
    const img = m.bmp ?? m.vf;
    st.recv++;
    st.lat.push(t2 - m.t0 - st.offset);
    if (img) {
      if (st.recv % 30 === 1) check(img);
      if (!st.png && st.recv > 60) {
        const oc = new OffscreenCanvas(
          img.width ?? img.displayWidth,
          img.height ?? img.displayHeight,
        );
        oc.getContext('2d').drawImage(img, 0, 0);
        st.png = 'pending';
        void oc
          .convertToBlob()
          .then((b) => b.arrayBuffer())
          .then((ab) => (st.png = [...new Uint8Array(ab)]));
      }
      if (m.vf) {
        const bmpP = createImageBitmap(m.vf);
        m.vf.close();
        void bmpP.then((b) => ctx.transferFromImageBitmap(b));
      } else ctx.transferFromImageBitmap(img);
    }
    shown(m.t0);
    port.postMessage({ ack: 1 });
  };
  const raw = window.__renderRiffRawEnginePort;
  const onRaw = (e) => {
    if (e.data?.kind !== 'sc07-port') return;
    port = e.ports[0];
    port.onmessage = onFrame;
    port.onmessageerror = () => {
      st.msgErr++;
      port.postMessage({ ack: 1 });
    };
  };
  raw?.addEventListener('message', onRaw);
  const onWin = (e) => {
    if (e.source !== window) return;
    if (e.data?.kind === 'sc07-osr-unavailable') st.osrUnavailable = true;
    if (e.data?.kind !== 'sc07-osr-frame') return;
    const t2 = now();
    const f = e.data.frame;
    const t0 = e.data.args?.[0];
    st.recv++;
    if (typeof t0 === 'number') st.lat.push(t2 - t0);
    if (st.recv % 30 === 1) check(f);
    if (!st.png && st.recv > 60) {
      const oc = new OffscreenCanvas(f.displayWidth, f.displayHeight);
      oc.getContext('2d').drawImage(f, 0, 0);
      st.png = 'pending';
      void oc
        .convertToBlob()
        .then((b) => b.arrayBuffer())
        .then((ab) => (st.png = [...new Uint8Array(ab)]));
    }
    ctx.drawImage(f, 0, 0, canvas.width, canvas.height);
    f.close();
    if (typeof t0 === 'number') shown(t0);
  };
  window.addEventListener('message', onWin);
  window.__sc07e = {
    st,
    setOffset: (o) => (st.offset = o),
    dispose: () => {
      raw?.removeEventListener('message', onRaw);
      window.removeEventListener('message', onWin);
      port?.close();
      box.remove();
    },
  };
  return !!raw;
}

/** OUTPUT: candidate 1 sender (bmp / clone / vf). */
function outputSender({ mode, w, h }) {
  const probe = window.__spikeSceneTab;
  const raw = window.__renderRiffRawEnginePort;
  if (!probe || !raw) return 'no probe or raw port';
  const st = { mode, sent: 0, dropped: 0, inflight: 0, createMs: [], postMs: [], errors: [] };
  const dpr = window.devicePixelRatio || 1;
  const canvas = document.createElement('canvas');
  canvas.style.cssText = `position:fixed;left:-20000px;top:0;width:${w / dpr}px;height:${h / dpr}px;`;
  document.body.appendChild(canvas);
  const detach = probe.attachScene(canvas);
  const mc = new MessageChannel();
  raw.postMessage({ kind: 'sc07-port' }, [mc.port2]);
  const port = mc.port1;
  const pongs = [];
  port.onmessage = (e) => {
    if (e.data.ack) st.inflight--;
    if (e.data.pong) {
      const t1 = performance.timeOrigin + performance.now();
      pongs.push({ t0: e.data.pong, te: e.data.te, t1 });
    }
  };
  const now = () => performance.timeOrigin + performance.now();
  const MAX_INFLIGHT = 2;
  const stop = probe.afterEveryFrame((views) => {
    if (!views.includes('scene')) return;
    if (st.inflight >= MAX_INFLIGHT) {
      st.dropped++;
      return;
    }
    const t0 = now();
    st.inflight++;
    try {
      if (mode === 'vf') {
        const vf = new VideoFrame(canvas, { timestamp: Math.round(t0 * 1000) });
        const tp = now();
        port.postMessage({ t0, vf }, [vf]);
        st.postMs.push(now() - tp);
        st.sent++;
        return;
      }
      createImageBitmap(canvas).then(
        (bmp) => {
          const t1 = now();
          st.createMs.push(t1 - t0);
          if (mode === 'bmp') port.postMessage({ t0, bmp }, [bmp]);
          else {
            port.postMessage({ t0, bmp });
            bmp.close();
          }
          st.postMs.push(now() - t1);
          st.sent++;
        },
        (e) => {
          st.errors.push(String(e));
          st.inflight--;
        },
      );
    } catch (e) {
      st.errors.push(String(e));
      st.inflight--;
    }
  });
  window.__sc07o = {
    st,
    ping: async (n) => {
      pongs.length = 0;
      for (let i = 0; i < n; i++) {
        port.postMessage({ ping: now() });
        await new Promise((r) => setTimeout(r, 20));
      }
      await new Promise((r) => setTimeout(r, 100));
      const offs = pongs.map((p) => p.te - (p.t0 + p.t1) / 2).sort((a, b) => a - b);
      const rtt = pongs.map((p) => p.t1 - p.t0).sort((a, b) => a - b);
      return {
        offset: offs[Math.floor(offs.length / 2)] ?? 0,
        rtt: rtt[Math.floor(rtt.length / 2)],
      };
    },
    dispose: () => {
      stop();
      detach();
      canvas.remove();
      port.close();
    },
  };
  return 'ok';
}

/** EDITOR: candidate 3, its own GPUDevice drawing N instanced cubes every other rAF. */
async function editorGpu({ w, h, n }) {
  if (!navigator.gpu) return 'no navigator.gpu';
  const adapter = await navigator.gpu.requestAdapter();
  const device = await adapter.requestDevice();
  const format = navigator.gpu.getPreferredCanvasFormat();
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;right:0;bottom:0;width:960px;height:540px;z-index:99;';
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.style.cssText = 'width:100%;height:100%;display:block;';
  box.appendChild(canvas);
  document.body.appendChild(box);
  const ctx = canvas.getContext('webgpu');
  ctx.configure({ device, format, alphaMode: 'opaque' });
  const code = `
struct U { vp: mat4x4f, t: f32 };
@group(0) @binding(0) var<uniform> u: U;
struct O { @builtin(position) p: vec4f, @location(0) n: vec3f };
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> O {
  // 36 vertices of a unit cube
  var c = array<vec3f, 8>(vec3f(-1,-1,-1),vec3f(1,-1,-1),vec3f(1,1,-1),vec3f(-1,1,-1),
                          vec3f(-1,-1,1),vec3f(1,-1,1),vec3f(1,1,1),vec3f(-1,1,1));
  var idx = array<u32, 36>(0,2,1,0,3,2, 4,5,6,4,6,7, 0,1,5,0,5,4, 3,6,2,3,7,6, 0,4,7,0,7,3, 1,2,6,1,6,5);
  var nrm = array<vec3f, 6>(vec3f(0,0,-1),vec3f(0,0,1),vec3f(0,-1,0),vec3f(0,1,0),vec3f(-1,0,0),vec3f(1,0,0));
  let fi = f32(ii);
  let g = vec3f(fi % 20.0, floor(fi / 20.0) % 10.0, floor(fi / 200.0)) - vec3f(9.5, 4.5, 4.5);
  let pos = c[idx[vi]] * 0.2 + g * 0.8 + vec3f(0, sin(u.t + fi) * 0.2, 0);
  var o: O;
  o.p = u.vp * vec4f(pos, 1);
  o.n = nrm[vi / 6u];
  return o;
}
@fragment fn fs(i: O) -> @location(0) vec4f {
  let l = max(dot(normalize(i.n), normalize(vec3f(0.4, 0.8, 0.5))), 0.1);
  return vec4f(vec3f(0.8, 0.7, 0.6) * l, 1);
}`;
  const mod = device.createShaderModule({ code });
  const pipe = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: mod, entryPoint: 'vs' },
    fragment: { module: mod, entryPoint: 'fs', targets: [{ format }] },
    primitive: { cullMode: 'none' },
    depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
  });
  const ubuf = device.createBuffer({
    size: 80,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const bg = device.createBindGroup({
    layout: pipe.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: ubuf } }],
  });
  const depth = device.createTexture({
    size: [w, h],
    format: 'depth24plus',
    usage: GPUTextureUsage.RENDER_ATTACHMENT,
  });
  const persp = (fy, a, nr, fr) => {
    const f = 1 / Math.tan(fy / 2);
    return [f / a, 0, 0, 0, 0, f, 0, 0, 0, 0, fr / (nr - fr), -1, 0, 0, (nr * fr) / (nr - fr), 0];
  };
  const mul = (a, b) => {
    const o = new Array(16).fill(0);
    for (let c = 0; c < 4; c++)
      for (let r = 0; r < 4; r++)
        for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
    return o;
  };
  const st = { frames: 0, spans: [], cpu: [] };
  let on = true;
  let tick = 0;
  const loop = (ts) => {
    if (!on) return;
    requestAnimationFrame(loop);
    if (tick++ % 2) return; // half rate
    const c0 = performance.now();
    const t = ts / 1000;
    const view = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -Math.sin(t * 0.2) * 2, -1, -14, 1];
    const vp = mul(persp(1, w / h, 0.1, 100), view);
    device.queue.writeBuffer(ubuf, 0, new Float32Array([...vp, t, 0, 0, 0]));
    const enc = device.createCommandEncoder();
    const pass = enc.beginRenderPass({
      colorAttachments: [
        {
          view: ctx.getCurrentTexture().createView(),
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: [0.1, 0.1, 0.12, 1],
        },
      ],
      depthStencilAttachment: {
        view: depth.createView(),
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
        depthClearValue: 1,
      },
    });
    pass.setPipeline(pipe);
    pass.setBindGroup(0, bg);
    pass.draw(36, n);
    pass.end();
    device.queue.submit([enc.finish()]);
    const s0 = performance.now();
    st.cpu.push(s0 - c0);
    void device.queue.onSubmittedWorkDone().then(() => st.spans.push(performance.now() - s0));
    st.frames++;
  };
  requestAnimationFrame(loop);
  window.__sc07g = {
    st,
    dispose: () => {
      on = false;
      box.remove();
      device.destroy();
    },
  };
  return 'ok';
}

/** OUTPUT: candidate 4, open the OSR child window and draw the scene view into it. */
function outputOsr({ w, h }) {
  const probe = window.__spikeSceneTab;
  const win = window.open('', 'sc07-osr', `popup,width=${w},height=${h}`);
  if (!win) return 'window.open refused';
  const doc = win.document;
  const body = doc.body ?? doc.documentElement.appendChild(doc.createElement('body'));
  body.style.cssText = 'margin:0;background:#000;overflow:hidden;';
  const canvas = doc.createElement('canvas');
  canvas.style.cssText = 'display:block;width:100vw;height:100vh;';
  body.appendChild(canvas);
  const detach = probe.attachScene(canvas);
  window.__sc07osr = {
    info: () => ({
      dpr: win.devicePixelRatio,
      cw: canvas.width,
      ch: canvas.height,
      iw: win.innerWidth,
      ih: win.innerHeight,
      vis: win.document.visibilityState,
      client: canvas.clientWidth,
    }),
    dispose: () => {
      detach();
      win.close();
    },
  };
  return 'ok';
}

// ---- run --------------------------------------------------------------------------------
const loads = () => loadavg().map((x) => Number(x.toFixed(2)));
const results = {};
const app = await electron.launch({
  args: ['.', `--user-data-dir=${userData}`],
  cwd: appDir,
  executablePath: electronBgExecutable({ quiet: true }) ?? undefined,
  env: { ...process.env, RENDER_RIFF_BACKGROUND: '1', RENDER_RIFF_SKETCH_ROOT: sketchRoot },
});
const log = (row, obj) => console.log(`[SC07] ${row} ${JSON.stringify(obj)}`);
try {
  const { page, editor } = await appWindows(app);
  for (const [n, p] of [
    ['output', page],
    ['editor', editor],
  ])
    p.on('console', (m) => {
      if (m.type() === 'error' || process.env.SC07_DEBUG) console.log(`[${n}] ${m.text()}`);
    });
  await page.waitForFunction(() => window.__renderRiffTest !== undefined, null, { timeout: 90000 });
  await page.waitForFunction(() => window.__spikeSceneTab !== undefined, null, { timeout: 30000 });
  const electronVersion = await app.evaluate(() => process.versions.electron);
  // open stage 3 (the scene view belongs to it): Control+Shift+<toggle key>, as measure-budget
  const stage3 = () => page.evaluate(() => window.__renderRiffStage3 !== undefined);
  await page
    .waitForFunction(() => window.__renderRiffStage3 !== undefined, null, { timeout: 8000 })
    .catch(() => {});
  if (!(await stage3())) {
    const k = readFileSync(join(appDir, 'src/shared/stage3-toggle.ts'), 'utf8').match(
      /STAGE3_TOGGLE_KEY = '(.)'/,
    )?.[1];
    await editor.keyboard.press(`Control+Shift+${k.toUpperCase()}`);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30000,
    });
  }
  await page.evaluate(() => window.api.capture.play({ file: 'demo.rrclip', loop: true }));
  await page.evaluate(() =>
    ['pointcloud', 'voxels', 'trails'].forEach((id) => window.__renderRiffVfx.setThrottle(id, 1)),
  );
  await page.evaluate(() => window.__renderRiffTest.graph.setResolution('1080p'));
  await installProbe(page);
  // settle: the first seconds after stage 3 opens stall (pipelines, first compile)
  for (let i = 0; i < 30; i++) {
    const s = await sample(page, 1000);
    if (s.intervals.length > 100 && Math.max(...s.intervals) < 50) break;
  }
  const rawOk = await editor.evaluate(() => !!window.__renderRiffRawEnginePort);
  log('setup', {
    electronVersion,
    rawPortInEditor: rawOk,
    dpr: await page.evaluate(() => window.devicePixelRatio),
  });

  const sceneButton = editor.getByTestId('monitor-scene');
  const setMonitor = async (open) => {
    if (((await sceneButton.getAttribute('aria-pressed')) === 'true') === open) return;
    await sceneButton.click();
    await page.waitForFunction(
      (o) => window.__renderRiffTest.graph.json()?.views.some((v) => v.name === 'scene') === o,
      open,
      { timeout: 30000 },
    );
  };

  const measureRow = async (id, extra) => {
    await page.waitForTimeout(warmup * 1000);
    const loadStart = loads();
    // count the candidate's own numbers over the sampling window only
    const reset = () => {
      for (const k of ['__sc07e', '__sc07o', '__sc07g']) {
        const st = window[k]?.st;
        if (!st) continue;
        for (const [f, v] of Object.entries(st)) {
          if (f === 'png') continue;
          if (Array.isArray(v)) v.length = 0;
          else if (typeof v === 'number' && !['offset', 'inflight'].includes(f)) st[f] = 0;
        }
      }
    };
    await page.evaluate(reset);
    await editor.evaluate(reset);
    await processInfo(app); // reset the CPU counters
    const s = await sample(page, seconds * 1000);
    const procs = await processInfo(app);
    const views = await page.evaluate(() =>
      window.__renderRiffTest.graph
        .json()
        ?.views.map((v) => `${v.name} ${v.renderSize.width}x${v.renderSize.height}`),
    );
    const own = extra ? await extra() : null;
    const r = {
      views,
      interval: stats(s.intervals),
      over2: s.intervals.filter((x) => x > 16.6).length,
      fps: s.intervals.length
        ? 1000 / (s.intervals.reduce((a, b) => a + b, 0) / s.intervals.length)
        : null,
      span: stats(s.spans),
      procs: procs.filter((p) => p.cpu > 0.5 || p.type === 'Tab' || p.type === 'GPU'),
      load: [loadStart, loads()],
      own,
    };
    let key = id;
    for (let i = 2; results[key]; i++) key = `${id}#${i}`;
    results[key] = r;
    log(key, r);
  };

  for (const id of wantRows) {
    console.log(`[SC07] row ${id}: ${warmup} s warm-up + ${seconds} s`);
    if (id === 'base') await measureRow(id);
    else if (id === 'mon') {
      await setMonitor(true);
      await measureRow(id, async () => {
        const bytes = await app.evaluate(async ({ BrowserWindow }) => {
          const w = BrowserWindow.getAllWindows().find(
            (x) => x.getTitle() === 'RenderRiff - Scene',
          );
          if (!w) return null;
          const img = await w.webContents.capturePage();
          return [...img.toPNG()];
        });
        return { png: savePng(id, bytes) };
      });
      await setMonitor(false);
    } else if (id === 'track') {
      await setMonitor(true);
      await page.waitForTimeout(1000);
      // output page: watch the monitor canvas; first scene frame rendered at a new width
      await page.evaluate(() => {
        const w = window.open('', 'render-riff-monitor-scene');
        const canvas = w?.document.querySelector('canvas');
        const t = { canvas: !!canvas, hits: [] };
        t.arm = (width) =>
          new Promise((res) => {
            const stop = window.__spikeSceneTab.afterEveryFrame((views) => {
              if (views.includes('scene') && canvas.width === width) {
                stop();
                res(performance.timeOrigin + performance.now());
              }
            });
          });
        window.__sc07t = t;
      });
      const parented = await app.evaluate(({ BrowserWindow }) => {
        const all = BrowserWindow.getAllWindows();
        const child = all.find((w) => w.getTitle() === 'RenderRiff - Scene');
        const ed = all.find((w) => /role=editor/.test(w.webContents.getURL()));
        if (!child || !ed) return { child: !!child, ed: !!ed };
        child.setParentWindow(ed);
        globalThis.__sc07child = child;
        globalThis.__sc07resize = [];
        child.on('resize', () =>
          globalThis.__sc07resize.push(performance.timeOrigin + performance.now()),
        );
        return {
          child: true,
          parent: child.getParentWindow() === ed,
          bounds: child.getBounds(),
          edBounds: ed.getBounds(),
        };
      });
      const steps = [];
      for (let i = 0; i < 30; i++) {
        const cssW = i % 2 ? 960 : 800;
        const dpr = await page.evaluate(
          () => window.open('', 'render-riff-monitor-scene').devicePixelRatio,
        );
        const arm = page.evaluate((px) => window.__sc07t.arm(px), Math.round(cssW * dpr));
        const set = await app.evaluate((_e, cw) => {
          const c = globalThis.__sc07child;
          const b = c.getBounds();
          const t0 = performance.timeOrigin + performance.now();
          c.setBounds({ x: b.x, y: b.y, width: cw, height: Math.round((cw * 9) / 16) });
          return { t0, setMs: performance.timeOrigin + performance.now() - t0 };
        }, cssW);
        const t1 = await arm;
        steps.push({ ms: t1 - set.t0, setMs: set.setMs });
      }
      const moveMs = await app.evaluate(() => {
        // a dock-splitter drag: 120 setPosition calls back to back (main-thread cost per call)
        const c = globalThis.__sc07child;
        const b = c.getBounds();
        const t0 = performance.now();
        for (let i = 0; i < 120; i++) c.setPosition(b.x + (i % 10), b.y);
        c.setPosition(b.x, b.y);
        return (performance.now() - t0) / 121;
      });
      const r = {
        parented,
        resizeToRenderedMs: stats(steps.map((s) => s.ms)),
        setBoundsCallMs: stats(steps.map((s) => s.setMs)),
        setPositionCallMs: Math.round(moveMs * 1000) / 1000,
      };
      results[id] = r;
      log(id, r);
      await app.evaluate(() => globalThis.__sc07child?.setParentWindow(null));
      await setMonitor(false);
    } else if (id === 'bmp' || id === 'clone' || id === 'vf') {
      const ok = await editor.evaluate(editorReceiver, { mode: id, w: W, h: H });
      const sent = await page.evaluate(outputSender, { mode: id, w: W, h: H });
      if (!ok || sent !== 'ok') {
        log(id, { error: `receiver ${ok} sender ${sent}` });
        continue;
      }
      await page.waitForTimeout(500);
      const clock = await page.evaluate(() => window.__sc07o.ping(20));
      await editor.evaluate((o) => window.__sc07e.setOffset(o), clock.offset);
      await measureRow(id, async () => {
        const o = await page.evaluate(() => {
          const s = window.__sc07o.st;
          return { ...s, createMs: s.createMs.slice(), postMs: s.postMs.slice() };
        });
        const e = await editor.evaluate(() => {
          const s = window.__sc07e.st;
          return {
            ...s,
            lat: s.lat.slice(),
            latShown: s.latShown.slice(),
            means: s.means.slice(),
            lit: s.lit.slice(),
          };
        });
        return {
          clock,
          sent: o.sent,
          dropped: o.dropped,
          errors: o.errors.slice(0, 3),
          createMs: stats(o.createMs),
          postMs: stats(o.postMs),
          recv: e.recv,
          msgErr: e.msgErr,
          recvFps: e.recv / seconds,
          latencyRecvMs: stats(e.lat),
          latencyNextRafMs: stats(e.latShown),
          pixelMean: stats(e.means),
          litFraction: stats(e.lit),
          png: savePng(id, e.png),
        };
      });
      await page.evaluate(() => window.__sc07o?.dispose());
      await editor.evaluate(() => window.__sc07e?.dispose());
    } else if (id === 'gpu2') {
      const ok = await editor.evaluate(editorGpu, { w: W, h: H, n: 2000 });
      if (ok !== 'ok') {
        log(id, { error: ok });
        continue;
      }
      await measureRow(id, async () => {
        const g = await editor.evaluate(() => {
          const s = window.__sc07g.st;
          return { frames: s.frames, spans: s.spans.slice(), cpu: s.cpu.slice() };
        });
        return {
          editorFrames: g.frames,
          editorFps: g.frames / (seconds + warmup),
          editorSpanMs: stats(g.spans),
          editorCpuMsPerFrame: stats(g.cpu),
        };
      });
      await editor.evaluate(() => window.__sc07g?.dispose());
    } else if (id === 'osrctl') {
      // control: an OSR window main creates itself (own renderer process, so no shared GPUDevice):
      // does `paint` deliver shared textures at all on this machine?
      const r = await app.evaluate(async ({ BrowserWindow }) => {
        const w = new BrowserWindow({
          show: false,
          width: 960,
          height: 540,
          webPreferences: {
            offscreen: { useSharedTexture: true },
            sandbox: true,
            backgroundThrottling: false,
          },
        });
        const g = { paints: 0, textures: 0, info: null };
        w.webContents.on('paint', (e) => {
          g.paints++;
          if (e.texture) {
            g.textures++;
            g.info ??= {
              pixelFormat: e.texture.textureInfo.pixelFormat,
              codedSize: e.texture.textureInfo.codedSize,
            };
            e.texture.release();
          }
        });
        w.webContents.setFrameRate(60);
        await w.loadURL(
          'data:text/html,<body style="margin:0"><div id=d style="width:100px;height:100px;background:red"></div><script>let i=0;(function f(){d.style.marginLeft=(i++%500)+"px";requestAnimationFrame(f)})()</script>',
        );
        await new Promise((res) => setTimeout(res, 2000));
        const size = await w.webContents.executeJavaScript('[innerWidth, innerHeight]');
        w.destroy();
        return { ...g, size };
      });
      results[id] = r;
      log(id, r);
    } else if (id === 'osr') {
      await editor.evaluate(editorReceiver, { mode: 'osr', w: W, h: H });
      const setup = await app.evaluate(
        ({ BrowserWindow, sharedTexture }, size) => {
          const all = BrowserWindow.getAllWindows();
          const out = all.find((w) => /role=output/.test(w.webContents.getURL()));
          const ed = all.find((w) => /role=editor/.test(w.webContents.getURL()));
          const g = (globalThis.__sc07g = {
            paints: 0,
            textures: 0,
            sent: 0,
            dropped: 0,
            inflight: 0,
            sendMs: [],
            errors: [],
            offscreen: null,
            hasSharedTexture: !!sharedTexture?.importSharedTexture,
            info: null,
          });
          out.webContents.setWindowOpenHandler((d) =>
            d.frameName === 'sc07-osr'
              ? {
                  action: 'allow',
                  overrideBrowserWindowOptions: {
                    show: false,
                    width: size.w,
                    height: size.h,
                    useContentSize: true,
                    frame: false,
                    webPreferences: {
                      offscreen: { useSharedTexture: true },
                      backgroundThrottling: false,
                      contextIsolation: true,
                      sandbox: true,
                    },
                  },
                }
              : { action: 'deny' },
          );
          out.webContents.once('did-create-window', (child) => {
            g.child = child;
            g.offscreen = child.webContents.isOffscreen();
            g.sizeAtCreate = child.getContentSize();
            child.setContentSize(size.w, size.h);
            child.webContents.startPainting();
            g.painting = child.webContents.isPainting();
            g.sizeAfter = child.getContentSize();
            setTimeout(() => {
              child.webContents.invalidate();
              child.setContentSize(size.w - 2, size.h);
            }, 500);
            try {
              child.webContents.setFrameRate(60);
            } catch (e) {
              g.errors.push(`setFrameRate ${e}`);
            }
            child.webContents.on('paint', (e) => {
              g.paints++;
              const tex = e.texture;
              if (!tex) return;
              g.textures++;
              g.info ??= {
                pixelFormat: tex.textureInfo.pixelFormat,
                codedSize: tex.textureInfo.codedSize,
              };
              if (g.inflight >= 2) {
                g.dropped++;
                tex.release();
                return;
              }
              g.inflight++;
              const t0 = performance.timeOrigin + performance.now();
              try {
                const imported = sharedTexture.importSharedTexture({
                  textureInfo: tex.textureInfo,
                  allReferencesReleased: () => tex.release(),
                });
                sharedTexture
                  .sendSharedTexture(
                    { frame: ed.webContents.mainFrame, importedSharedTexture: imported },
                    t0,
                  )
                  .then(() => {
                    g.sent++;
                    g.sendMs.push(performance.timeOrigin + performance.now() - t0);
                  })
                  .catch((err) => g.errors.length < 5 && g.errors.push(String(err)))
                  .finally(() => {
                    imported.release();
                    g.inflight--;
                  });
              } catch (err) {
                g.inflight--;
                tex.release();
                if (g.errors.length < 5) g.errors.push(String(err));
              }
            });
          });
          return { hasSharedTexture: g.hasSharedTexture };
        },
        { w: W, h: H },
      );
      const opened = await page.evaluate(outputOsr, { w: W, h: H });
      await page.waitForTimeout(1500);
      const early = await app.evaluate(() => {
        const g = globalThis.__sc07g;
        return {
          offscreen: g.offscreen,
          paints: g.paints,
          textures: g.textures,
          errors: g.errors,
          sizeAtCreate: g.sizeAtCreate,
          sizeAfter: g.sizeAfter,
          painting: g.painting,
          sizeNow: g.child?.getContentSize(),
          visible: g.child?.isVisible(),
        };
      });
      log('osr-setup', {
        setup,
        opened,
        early,
        osr: await page.evaluate(() => window.__sc07osr?.info()),
      });
      await measureRow(id, async () => {
        const g = await app.evaluate(() => {
          const g = globalThis.__sc07g;
          return {
            offscreen: g.offscreen,
            paints: g.paints,
            textures: g.textures,
            sent: g.sent,
            dropped: g.dropped,
            sendMs: g.sendMs.slice(),
            errors: g.errors,
            info: g.info,
          };
        });
        const e = await editor.evaluate(() => {
          const s = window.__sc07e.st;
          return {
            recv: s.recv,
            png: s.png,
            lat: s.lat.slice(),
            latShown: s.latShown.slice(),
            means: s.means.slice(),
            lit: s.lit.slice(),
            osrUnavailable: !!s.osrUnavailable,
          };
        });
        return {
          ...g,
          sendMs: stats(g.sendMs),
          recv: e.recv,
          recvFps: e.recv / seconds,
          osrUnavailable: e.osrUnavailable,
          latencyRecvMs: stats(e.lat),
          latencyNextRafMs: stats(e.latShown),
          pixelMean: stats(e.means),
          litFraction: stats(e.lit),
          png: savePng(id, e.png),
        };
      });
      await page.evaluate(() => window.__sc07osr?.dispose());
      await editor.evaluate(() => window.__sc07e?.dispose());
    }
  }
  const out = join(
    root,
    'out',
    'measure',
    `sc07-${new Date().toISOString().replace(/[:.]/g, '-')}.json`,
  );
  mkdirSync(join(root, 'out', 'measure'), { recursive: true });
  writeFileSync(
    out,
    JSON.stringify(
      {
        date: new Date().toISOString(),
        electronVersion,
        cores: cpus().length,
        seconds,
        warmup,
        results,
      },
      null,
      2,
    ) + '\n',
  );
  console.log(`[SC07] json: ${out}`);
} finally {
  await app.close();
  rmSync(userData, { recursive: true, force: true });
  rmSync(sketchRoot, { recursive: true, force: true });
}
