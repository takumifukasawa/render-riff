// RF04 (user 2026-12-01, after RF03): "今度はgizmoなどなども移動が遅すぎますね" — the gizmo and the
// object move far too slowly in the real app, although RF02 / RF03 measure ~12 ms op -> picture in
// a small off-screen window. This spec drags in conditions closer to the user's: a large editor
// window (1800 x 1100 CSS px) at DPR 2 (`--force-device-scale-factor=2`), the Scene view tab large
// (Production layout), the default sample scene; once at the display rate and once with the output
// rendering at 60 /s (host divisor 2 on a 120 Hz display = the user's 60 Hz output display). It
// splits pointer -> picture into its stages and prints them (`[rf04]` lines).
//
// Asserts (budgets in output frames, so they hold on a 60 or 120 Hz machine):
//  - drag math: the point of the axis grabbed at the press is under the release cursor (<= 2 px);
//  - op -> picture drawn in the editor within 2 output frames + 4 ms (p50) / 3 frames + 6 ms (p90);
//  - the view renders every output frame while dragging (scene frames / output frames >= 0.8,
//    counted against the output's own rendered frames, not the wall clock);
//  - the editor keeps up: pictures drawn per output frame >= 0.8, and OS pointer event -> the
//    editor frame showing it <= 2 output frames + 10 ms (p50);
//  - one drag = one undo step.
// The mouse is driven like a real one (a move every 8 ms through CDP, not one round trip each):
// at that rate the editor's per-edit work decides everything (baseline d1edeba: ~10 ms per edit,
// the editor fell to ~40 frames / s, pointer -> picture 80 ms p50; see decision 0014 RF04).
import type { Page } from '@playwright/test';
import type { Entity } from '@render-riff/scene';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import type {} from '../src/renderer/src/scene-view/scene-tab-boot';
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';
import { expect, launchApp, test } from './fixtures';
import { PERF } from './perf';
import { activateTab, giveSceneViewRoom, toLayout } from './ui';
import { rot, testEntity } from '../../../packages/scene/src/test-builders';

// RF04: latency / frame-rate budgets: run in a worker of their own, so the shared worker app of the
// earlier spec files is closed and does not render (GPU) next to this spec's app (RF02 failed once
// in a full run while passing alone: the output dropped frames under that load)
test.use({ app: 'latency' });

type Vec3 = [number, number, number];
type P = { x: number; y: number };
type Move = { ev: number; run: number; x: number; y: number; raw: boolean; done?: number };

const state = (p: Page) =>
  p.evaluate(
    () => window.__renderRiffTest!.scene?.state() ?? null,
  ) as Promise<SceneStateView | null>;
const q = (a: number[], f: number) =>
  [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * f))] ?? NaN;
const fmt = (a: number[]) =>
  a.length ? `p50 ${q(a, 0.5).toFixed(1)} p90 ${q(a, 0.9).toFixed(1)} (n ${a.length})` : 'n 0';
const wallNow = (p: Page) => p.evaluate(() => performance.timeOrigin + performance.now());

/** Median rAF interval of a page (ms). */
const vsyncOf = (p: Page) =>
  p.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const ts: number[] = [];
        const loop = (t: number) => {
          ts.push(t);
          if (ts.length < 40) requestAnimationFrame(loop);
          else {
            const d = ts.slice(1).map((v, i) => v - ts[i]!);
            resolve([...d].sort((a, b) => a - b)[d.length >> 1]!);
          }
        };
        requestAnimationFrame(loop);
      }),
  );

/** Editor probes: every pointermove on the picture (event time, run time, point), rAF, long tasks. */
async function installProbes(editor: Page): Promise<void> {
  await editor.evaluate(() => {
    const w = window as unknown as { __rf04: { moves: Move[]; long: number[][]; raf: number[] } };
    w.__rf04 = { moves: [], long: [], raf: [] };
    const canvas = document.querySelector('[data-testid="scene-view-canvas"]')!;
    const note = (e: Event) => {
      const pe = e as PointerEvent;
      w.__rf04.moves.push({
        ev: performance.timeOrigin + pe.timeStamp,
        run: performance.timeOrigin + performance.now(),
        x: pe.clientX,
        y: pe.clientY,
        raw: e.type === 'pointerrawupdate',
      });
    };
    canvas.addEventListener('pointermove', note, { capture: true });
    canvas.addEventListener('pointerrawupdate', note, { capture: true });
    // after the app's own listener (registered earlier on the same element) and its microtasks
    // (React's re-render of a store change): how long the editor spends on one sample
    const done = () => {
      const m = w.__rf04.moves.at(-1);
      if (m) m.done = performance.timeOrigin + performance.now();
    };
    canvas.addEventListener('pointermove', done);
    canvas.addEventListener('pointerrawupdate', done);
    new PerformanceObserver((l) => {
      for (const x of l.getEntries())
        w.__rf04.long.push([performance.timeOrigin + x.startTime, x.duration]);
    }).observe({ type: 'longtask' });
    const loop = (t: number) => {
      w.__rf04.raf.push(performance.timeOrigin + t);
      if (w.__rf04.raf.length > 4000) w.__rf04.raf.splice(0, 2000);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  });
}

declare global {
  interface Window {
    __rf04?: { moves: Move[]; long: number[][]; raf: number[] };
  }
}

type Mover = (x: number, y: number) => Promise<unknown>;

type DragResult = {
  vsync: number;
  opToDrawn: number[];
  perFrame: number;
  endErr: number;
  /** OS pointer event -> the editor frame after the picture showing it was drawn (ms). */
  cursorToPicture: number[];
  /** Pictures drawn in the editor per output frame rendered during the drag. */
  drawnPerFrame: number;
  undo: boolean;
};

/**
 * One drag of the X arrow of `id` by `px` CSS px along its screen direction (sign = direction),
 * in `steps` real mouse moves; prints the stages.
 */
async function measureDrag(
  label: string,
  editor: Page,
  output: Page,
  id: string,
  px: number,
  steps: number,
  /** Real-mouse pacing: one move every `everyMs` (CDP, not awaited one by one). */
  mover: Mover,
  everyMs: number,
): Promise<DragResult> {
  const gz = await editor.evaluate(() => window.__renderRiffSceneTab!.gizmo());
  const handle = gz.handles!.x!;
  const pos0 = (await state(editor))!.scene.entities.find((e) => e.id === id)!.transform.t as Vec3;
  const origin = (await editor.evaluate((x) => window.__renderRiffSceneTab!.clientPoint(x), pos0))!;
  const len = Math.hypot(handle.x - origin.x, handle.y - origin.y) || 1;
  const ux = (handle.x - origin.x) / len;
  const uy = (handle.y - origin.y) / len;
  const vsync = await vsyncOf(output);
  const depth0 = (await state(editor))!.undoDepth!;
  const out0 = await output.evaluate(() => window.__renderRiffTest!.sceneTab!.stats());
  const host0 = await output.evaluate(() => window.__renderRiffTest!.graph.stats().rendered);
  await output.evaluate(() => window.__renderRiffStage3!.frameTimes(true));

  await editor.mouse.move(handle.x, handle.y);
  await editor.mouse.down();
  const t0 = await wallNow(editor);
  const hostA = await output.evaluate(() => window.__renderRiffTest!.graph.stats().rendered);
  const sentA = (await output.evaluate(() => window.__renderRiffTest!.sceneTab!.stats())).sent;
  const sent: Promise<unknown>[] = [];
  const tn0 = performance.now();
  for (let i = 1; i <= steps; i++) {
    const k = (px / steps) * i;
    const due = tn0 + i * everyMs;
    while (performance.now() < due - 1.5) await new Promise((r) => setTimeout(r, 1));
    while (performance.now() < due);
    sent.push(mover(handle.x + ux * k, handle.y + uy * k));
  }
  await Promise.all(sent);
  const t1 = await wallNow(editor);
  const hostB = await output.evaluate(() => window.__renderRiffTest!.graph.stats().rendered);
  const sentB = (await output.evaluate(() => window.__renderRiffTest!.sceneTab!.stats())).sent;
  await editor.waitForTimeout(250);
  await editor.mouse.up();
  await editor.waitForTimeout(300);

  const log = await editor.evaluate(() => window.__renderRiffSceneTab!.latencyLog());
  const out = await output.evaluate(() => window.__renderRiffTest!.sceneTab!.stats());
  const probes = (await editor.evaluate(() => window.__rf04!))!;
  const gpu = await output.evaluate(() => window.__renderRiffStage3!.frameTimes(true));
  const inDrag = (t: number) => t >= t0 && t <= t1;
  const ops = log.ops.filter((o) => o.at >= t0 - 5);
  const frames = log.frames.filter((f) => f.at >= t0 - 5);
  const oOps = out.trace.ops.filter((o) => o.at >= t0 - 5);
  const oFrames = out.trace.frames.filter((f) => f.at >= t0 - 5);
  const moves = probes.moves.filter((m) => m.run >= t0 - 5);

  // --- stages, per batch (each pointermove = one batch) --------------------------------------
  const inputDelay = moves.filter((m) => inDrag(m.run) && !m.raw).map((m) => m.run - m.ev);
  const handlerMs = moves
    .filter((m) => inDrag(m.run) && m.done !== undefined)
    .map((m) => m.done! - m.run);
  const rafGaps = probes.raf
    .filter(inDrag)
    .slice(1)
    .map((t, i, a) => (i ? t - a[i - 1]! : 0))
    .slice(1);
  const rawDelay = moves.filter((m) => inDrag(m.run) && m.raw).map((m) => m.run - m.ev);
  const opToOut: number[] = [];
  const outToFrame: number[] = [];
  const frameToDrawn: number[] = [];
  const opToDrawn: number[] = [];
  const drawnToRaf: number[] = [];
  const cursorToPicture: number[] = [];
  const trail: number[] = [];
  for (const o of ops) {
    const f = frames.find((x) => x.docSeq !== null && x.docSeq >= o.seq && x.at >= o.at);
    if (!f) continue;
    opToDrawn.push(f.at - o.at);
    const next = probes.raf.find((t) => t > f.at);
    if (next !== undefined) drawnToRaf.push(next - f.at);
    const src = moves.filter((m) => m.run <= o.at + 0.5).at(-1);
    if (src && next !== undefined) {
      cursorToPicture.push(next - src.ev);
      // the cursor when that picture reached the screen vs the cursor that made it
      const now = moves.filter((m) => m.ev <= next).at(-1);
      if (now && inDrag(src.run)) trail.push(Math.hypot(now.x - src.x, now.y - src.y));
    }
    const r = oOps.find((x) => x.seq === o.seq);
    if (!r) continue;
    opToOut.push(r.at - o.at);
    const of = oFrames.find((x) => x.docSeq !== null && x.docSeq >= o.seq && x.at >= r.at);
    if (!of) continue;
    outToFrame.push(of.at - r.at);
    frameToDrawn.push(f.at - of.at);
  }
  const dragS = (t1 - t0) / 1000;
  const hostFrames = hostB - hostA;
  const perFrame = (sentB - sentA) / Math.max(1, hostFrames);
  const longTasks = probes.long.filter(([at]) => inDrag(at!)).map(([, ms]) => ms!);
  const shown = frames.filter((f) => inDrag(f.at));
  const gaps = shown.slice(1).map((f, i) => f.at - shown[i]!.at);
  const speed = Math.abs(px) / (t1 - t0);

  // --- drag math: the grabbed axis point is under the release cursor --------------------------
  const grab = await editor.evaluate(
    ({ pos, target }) => {
      const d = (s: number) => {
        const p = window.__renderRiffSceneTab!.clientPoint([pos[0] + s, pos[1], pos[2]]);
        return p ? Math.hypot(p.x - target.x, p.y - target.y) : Infinity;
      };
      let lo = -3;
      let hi = 3;
      for (let i = 0; i < 80; i++) {
        const a = lo + (hi - lo) / 3;
        const b = hi - (hi - lo) / 3;
        if (d(a) < d(b)) hi = b;
        else lo = a;
      }
      return (lo + hi) / 2;
    },
    { pos: pos0, target: handle },
  );
  const end: P = { x: handle.x + ux * px, y: handle.y + uy * px };
  const moved = (await state(editor))!.scene.entities.find((e) => e.id === id)!.transform.t as Vec3;
  const endPt = (await editor.evaluate((x) => window.__renderRiffSceneTab!.clientPoint(x), [
    moved[0] + grab,
    moved[1],
    moved[2],
  ] as Vec3))!;
  const endErr = Math.hypot(endPt.x - end.x, endPt.y - end.y);

  const L = `[rf04 ${label}]`;
  console.log(
    `${L} output vsync ${vsync.toFixed(1)} ms x divisor -> ${(1000 / (hostFrames / dragS)).toFixed(1)} ms per output frame; ` +
      `cursor ${speed.toFixed(2)} px/ms; ${(moves.filter((m) => inDrag(m.run) && !m.raw).length / dragS) | 0} moves/s`,
  );
  console.log(
    `${L} OS event -> pointermove dispatched ${fmt(inputDelay)} ms; -> pointerrawupdate dispatched ${fmt(rawDelay)} ms`,
  );
  console.log(
    `${L} editor time per used sample (input handler + React) ${fmt(handlerMs.filter((x) => x > 0.3))} ms; editor rAF gaps ${fmt(rafGaps)} ms`,
  );
  console.log(`${L} op sent -> output received ${fmt(opToOut)} ms`);
  console.log(
    `${L} output received -> frame submitted (wait for tick + render CPU) ${fmt(outToFrame)} ms`,
  );
  console.log(
    `${L} submit -> GPU done ${fmt(gpu.slice(-300))} ms; createImageBitmap ${fmt(out.createMs.slice(-300))} ms; post ${fmt(out.postMs.slice(-300))} ms`,
  );
  console.log(
    `${L} frame submitted -> drawn in editor ${fmt(frameToDrawn)} ms; drawn -> editor rAF (composite) ${fmt(drawnToRaf)} ms`,
  );
  console.log(
    `${L} op sent -> drawn ${fmt(opToDrawn)} ms = ${(q(opToDrawn, 0.5) / (hostFrames ? (t1 - t0) / hostFrames : vsync)).toFixed(2)} output frames (p50)`,
  );
  console.log(
    `${L} pointer event -> picture on screen (next editor rAF) ${fmt(cursorToPicture)} ms; the picture trails the cursor ${fmt(trail)} px`,
  );
  console.log(
    `${L} during the drag: ${(hostFrames / dragS).toFixed(0)} output frames/s, ${((sentB - sentA) / dragS).toFixed(0)} scene frames sent/s (${perFrame.toFixed(2)} per output frame), ` +
      `${(shown.length / dragS).toFixed(0)} drawn/s, gaps ${fmt(gaps)} ms; dropped ${out.dropped - out0.dropped}; editor long tasks [${longTasks.map((m) => m.toFixed(0))}]; ` +
      `host frames since ${hostB - host0}`,
  );
  console.log(`${L} grabbed axis point vs release cursor ${endErr.toFixed(2)} px`);
  return {
    vsync: hostFrames ? (t1 - t0) / hostFrames : vsync,
    opToDrawn,
    perFrame,
    endErr,
    cursorToPicture,
    drawnPerFrame: shown.length / Math.max(1, hostFrames),
    undo: (await state(editor))!.undoDepth === depth0 + 1,
  };
}

test(
  'RF04: gizmo drag in real-like conditions (large view, DPR 2, 120 and 60 /s output): stages and budgets',
  { tag: PERF },
  async () => {
    test.setTimeout(300_000);
    const app = await launchApp({ args: ['--force-device-scale-factor=2'] });
    try {
      const { editor, page: output } = app.hook;
      await app.hook.app.evaluate(({ BrowserWindow }) => {
        for (const w of BrowserWindow.getAllWindows())
          if (w.webContents.getURL().includes('role=editor')) w.setContentSize(1800, 1100);
      });
      await expect
        .poll(async () => (await state(editor))?.origin, { timeout: 30_000 })
        .toBe('created');
      await toLayout(editor, 'production');
      await giveSceneViewRoom(editor);
      await activateTab(editor, 'Scene view');
      await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
      await output.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
        timeout: 30_000,
      });
      await expect
        .poll(() => editor.getByTestId('scene-view').getAttribute('data-status'), {
          timeout: 30_000,
        })
        .toBe('live');
      const env = await editor.evaluate(() => {
        const r = document.querySelector('[data-testid="scene-view"]')!.getBoundingClientRect();
        return { dpr: devicePixelRatio, w: innerWidth, h: innerHeight, vw: r.width, vh: r.height };
      });
      expect(env.dpr).toBe(2);
      await editor.waitForTimeout(500);
      const tab = await output.evaluate(() => window.__renderRiffTest!.sceneTab!.stats());
      console.log(
        `[rf04] editor ${env.w}x${env.h} css @ dpr ${env.dpr}, Scene view ${env.vw | 0}x${env.vh | 0} css; ` +
          `the tab asks ${tab.size.width}x${tab.size.height} px, the view renders ${tab.canvas?.width}x${tab.canvas?.height}; ` +
          `${(await state(editor))!.scene.entities.length} entities in the sample scene`,
      );

      const cam0 = (await output.evaluate(() => window.__renderRiffStage3!.sceneCamera()))!;
      const at: Vec3 = [
        cam0[12]! - 3 * cam0[8]!,
        cam0[13]! - 3 * cam0[9]!,
        cam0[14]! - 3 * cam0[10]!,
      ];
      const cube: Entity = testEntity({
        id: 'rf04-cube',
        name: 'RF04 cube',
        parent: null,
        transform: { t: at, r: rot(), s: [0.6, 0.6, 0.6] },
        role: 'mesh',
        sub: 'cube',
        data: { color: [0.8, 0.8, 0.8] },
        components: [],
      });
      await editor.evaluate(
        (c) => window.__renderRiffTest!.scene!.apply!([{ op: 'add', entities: [c] }]),
        cube,
      );
      await editor.waitForTimeout(500);
      const centre = (await editor.evaluate(
        (x) => window.__renderRiffSceneTab!.clientPoint(x),
        at,
      ))!;
      await editor.mouse.click(centre.x - 14, centre.y + 14);
      await expect
        .poll(
          async () => (await editor.evaluate(() => window.__renderRiffSceneTab!.gizmo())).target,
        )
        .toBe('rf04-cube');
      await editor.waitForTimeout(700);
      await installProbes(editor);

      // a real mouse: moves at a steady rate with the left button held, not one round trip each
      const cdp = await app.hook.app.context().newCDPSession(editor);
      const mover: Mover = (x, y) =>
        cdp.send('Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x,
          y,
          button: 'left',
          buttons: 1,
        });
      const runs: DragResult[] = [];
      runs.push(await measureDrag('display rate', editor, output, 'rf04-cube', 300, 150, mover, 8));
      // the user's output window is on a 60 Hz display: the output renders at 60 /s
      const v = await vsyncOf(output);
      const div = Math.max(1, Math.round(16.6 / v));
      await output.evaluate((n) => window.__renderRiffTest!.timing.setDivisor(n), div);
      await editor.waitForTimeout(800);
      runs.push(
        await measureDrag(
          `60 /s (divisor ${div})`,
          editor,
          output,
          'rf04-cube',
          -300,
          150,
          mover,
          8,
        ),
      );
      await output.evaluate(() => window.__renderRiffTest!.timing.setDivisor(1));

      for (const r of runs) {
        expect(r.opToDrawn.length).toBeGreaterThan(25);
        expect(r.endErr).toBeLessThanOrEqual(2);
        expect(q(r.opToDrawn, 0.5)).toBeLessThanOrEqual(2 * r.vsync + 4);
        expect(q(r.opToDrawn, 0.9)).toBeLessThanOrEqual(3 * r.vsync + 6);
        expect(r.perFrame).toBeGreaterThanOrEqual(0.8);
        expect(r.drawnPerFrame).toBeGreaterThanOrEqual(0.8);
        expect(q(r.cursorToPicture, 0.5)).toBeLessThanOrEqual(2 * r.vsync + 10);
        expect(r.undo).toBe(true);
      }
    } finally {
      await app.close();
    }
  },
);
