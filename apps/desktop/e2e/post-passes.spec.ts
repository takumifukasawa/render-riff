// G5P3 (decision 0046): the files of `post/` run as post passes, on real WebGPU. The first time the
// compiler's `fragmentPost` output is drawn. Read through the debug tap on the stage-1 view:
// - the sample of the plan (scanlines) over a known colour gives the computed colours, so the two
//   passes also ran in priority order; swapped, the picture is the flat colour;
// - point / priority / enabled / values build no pipeline;
// - a broken GLSL keeps the picture; a file added from outside runs, a deleted one goes;
// - the 17th file is one diagnostic; everything is back after a device loss;
// - with Stage 3 open, the Frame Debugger shows a pass that reads `prev`.
// The rules of the files themselves are in packages/features post-file.test.ts, the rest of the
// behaviour in host/post-passes.test.ts.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {} from '../src/renderer/src/preload-check'; // Window.api typing
import type {} from '../src/renderer/src/stage3/test-hook';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import { expect, launchApp, test } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import { activateTab, menuShowPanel, toLayout } from './ui';

const SCANLINES = `/* rr-post
{"doc": "Horizontal scanlines.",
 "params": {
   "density":  {"type": "float", "default": 240, "min": 1, "max": 2000, "unit": "lines", "doc": "Lines per screen height."},
   "strength": {"type": "float", "default": 0.35, "min": 0, "max": 1, "doc": "0 = off, 1 = full."},
   "tint":     {"type": "vec3", "default": [1, 1, 1], "doc": "Linear RGB multiplier of the bright lines."}}}
*/
vec3 post(vec3 color, vec2 uv, float density, float strength, vec3 tint) {
    float wave = 0.5 + 0.5 * sin(uv.y * density * 6.2831853);
    return color * mix(vec3(1.0), tint * wave, strength);
}
`;
const FLAT = `/* rr-post
{"doc": "One colour.", "params": {"colour": {"type": "vec3", "default": [0, 0, 0], "doc": "Linear RGB."}}}
*/
vec3 post(vec3 color, vec2 uv, vec3 colour) {
    return colour;
}
`;
const HALF = `vec3 post(vec3 color, vec2 uv) {
    return color * 0.5;
}
`;
const RISE = `/* rr-post
{"doc": "Rises to 1.", "reads": ["prev"]}
*/
vec3 post(vec3 color, vec2 uv) {
    return min(rrPrevLod(uv, 0.0).rgb + vec3(0.02), vec3(1.0));
}
`;

type Rgb = [number, number, number];
const GREY: Rgb = [0.5, 0.5, 0.5];
const LINES = { density: 6, strength: 0.5, tint: [1, 0.5, 0.25] as Rgb };

test('G5P3: post/ files: order, moves without a pipeline, outside edits, the cap, device loss, Frame Debugger', async () => {
  test.setTimeout(300_000);
  const sketchRoot = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-g5p3-sketch-')));
  const dir = join(sketchRoot, 'post');
  mkdirSync(dir, { recursive: true });
  const write = (file: string, text: string) => writeFileSync(join(dir, file), text);
  const pass = (id: string, shader: string, rest: Record<string, unknown>) =>
    write(`${id}.post.json`, JSON.stringify({ version: 1, id, shader, point: 'final', ...rest }));
  const flat = (rest: Record<string, unknown>) =>
    pass('flat', 'flat.glsl', { values: { colour: GREY }, ...rest });
  write('scanlines.glsl', SCANLINES);
  write('flat.glsl', FLAT);
  pass('scanlines', 'scanlines.glsl', { point: 'afterTonemap', priority: 1, values: LINES });
  flat({ point: 'afterTonemap', priority: 0 });
  const app = await launchApp({ sketchRoot });
  try {
    const { editor, page } = app.hook;
    const stats = async () =>
      (await page.evaluate(() => window.__renderRiffTest!.postPasses!.stats()))!;
    const running = () =>
      page.evaluate(() =>
        window
          .__renderRiffTest!.graph.json()!
          .views[0]!.passes.filter((n) => n.startsWith('post:'))
          .map((n) => n.slice(5)),
      );
    const diagnostics = (id: string) =>
      editor.evaluate((i) => window.__renderRiffTest!.functions!.diagnostics(i), id);
    /** Mean colour of the stage-1 view, 3 decimals. */
    const mean = async (name: string) =>
      (await page.evaluate((n) => window.__renderRiffTest!.graph.sample('stage1', n), name)).mean
        .slice(0, 3)
        .map((v) => Math.round(v * 1000) / 1000);
    /** The largest distance of a pixel column from `want`. */
    const columnError = (want: { base: Rgb; lines: typeof LINES }) =>
      page.evaluate(async ({ base, lines }) => {
        const g = window.__renderRiffTest!.graph;
        const { height } = g.json()!.views[0]!.renderSize;
        const r = await g.read('stage1', 'tonemapped', { x: 40, y: 0, width: 1, height });
        let worst = 0;
        for (let y = 0; y < height; y++) {
          const wave = 0.5 + 0.5 * Math.sin(((y + 0.5) / height) * lines.density * 6.2831853);
          for (let c = 0; c < 3; c++) {
            const k = 1 + (lines.tint[c]! * wave - 1) * lines.strength;
            worst = Math.max(worst, Math.abs(r.data[y * r.channels + c]! - base[c]! * k));
          }
        }
        return worst;
      }, want);

    // the sample over the flat colour, as computed
    await expect.poll(running, { timeout: 60_000 }).toEqual(['flat', 'scanlines']);
    await expect.poll(() => columnError({ base: GREY, lines: LINES })).toBeLessThan(3e-3);
    const { builds } = await stats();
    expect(builds).toBe(2);
    // a live value (as MIDI, a timeline or params.set write it)
    await page.evaluate(() =>
      window.__renderRiffTest!.graph.setPost({ 'post.flat.colour': [0.8, 0.4, 0.2] }),
    );
    await expect
      .poll(() => columnError({ base: [0.8, 0.4, 0.2], lines: LINES }))
      .toBeLessThan(3e-3);

    // priority, then point, then off and on: the files say so, no pipeline is built
    flat({ point: 'afterTonemap', priority: 2 });
    await expect.poll(running, { timeout: 15_000 }).toEqual(['scanlines', 'flat']);
    expect(await mean('tonemapped')).toEqual([0.8, 0.4, 0.2]); // the live value stayed
    flat({ values: { colour: [0.25, 0.5, 0.75] } });
    await expect.poll(() => mean('graded'), { timeout: 15_000 }).toEqual([0.25, 0.5, 0.75]);
    pass('scanlines', 'scanlines.glsl', { point: 'final', enabled: false, values: LINES });
    await expect.poll(running, { timeout: 15_000 }).toEqual(['flat']);
    pass('scanlines', 'scanlines.glsl', { point: 'final', values: { ...LINES, strength: 0 } });
    await expect.poll(running, { timeout: 15_000 }).toEqual(['flat', 'scanlines']);
    expect(await mean('graded')).toEqual([0.25, 0.5, 0.75]);
    expect((await stats()).builds).toBe(builds);

    // a broken GLSL: the picture and one diagnostic with the file's line
    write('flat.glsl', FLAT.replace('return colour', 'return colouur'));
    await expect
      .poll(
        async () => (await diagnostics('post.flat')).map((d) => [d.message, d.position?.line]),
        {
          timeout: 15_000,
        },
      )
      .toEqual([[expect.stringMatching(/colouur/), 5]]);
    expect(await mean('graded')).toEqual([0.25, 0.5, 0.75]);
    // and the Code tab lists the passes' files
    expect(
      (await editor.evaluate(() => window.__renderRiffTest!.functions!.list()))
        .map((f) => f.id)
        .filter((id) => id === 'post.flat' || id === 'post.scanlines')
        .sort(),
    ).toEqual(['post.flat', 'post.scanlines']);
    write('flat.glsl', FLAT);
    await expect.poll(() => diagnostics('post.flat'), { timeout: 15_000 }).toEqual([]);

    // added from outside, the JSON first; deleted: the pass is gone
    pass('half', 'half.glsl', { priority: 9 });
    write('half.glsl', HALF);
    await expect.poll(() => mean('graded'), { timeout: 15_000 }).toEqual([0.125, 0.25, 0.375]);
    rmSync(join(dir, 'half.post.json'));
    await expect.poll(() => mean('graded'), { timeout: 15_000 }).toEqual([0.25, 0.5, 0.75]);
    expect((await stats()).passes.map((p) => p.id)).toEqual(['flat', 'scanlines']);

    // 17 files: one is not used and says so, the others run
    for (let i = 10; i < 25; i++) pass(`x${i}`, 'half.glsl', { enabled: false });
    await expect.poll(async () => (await stats()).passes.length, { timeout: 15_000 }).toBe(16);
    await expect.poll(async () => (await stats()).waiting).toHaveLength(1);
    const [over] = (await stats()).waiting;
    await expect
      .poll(async () => (await diagnostics(`post/${over}.post.json`)).map((d) => d.message))
      .toEqual([expect.stringMatching(/^too many post files/)]);
    expect((await stats()).passes.flatMap((p) => p.problems)).toEqual([]);
    expect(await mean('graded')).toEqual([0.25, 0.5, 0.75]);
    for (let i = 10; i < 25; i++) rmSync(join(dir, `x${i}.post.json`));
    await expect.poll(async () => (await stats()).passes.length, { timeout: 15_000 }).toBe(2);

    // a lost device: built again from the same sources
    const count = await page.evaluate(() => {
      const g = window.__renderRiffTest!.graph;
      const n = g.stats().recovery.count;
      g.failure.loseDevice();
      return n;
    });
    await expect
      .poll(() => page.evaluate(() => window.__renderRiffTest!.graph.stats().recovery.count), {
        timeout: 30_000,
      })
      .toBe(count + 1);
    await expect.poll(running, { timeout: 30_000 }).toEqual(['flat', 'scanlines']);
    await expect.poll(() => mean('graded')).toEqual([0.25, 0.5, 0.75]);

    // a pass that reads `prev`, in the Frame Debugger's capture of the game view
    write('rise.glsl', RISE);
    pass('rise', 'rise.glsl', { priority: 20 });
    await expect.poll(() => mean('graded'), { timeout: 30_000 }).toEqual([1, 1, 1]);
    expect((await stats()).historyBytes).toBeGreaterThan(0);
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    await page.waitForTimeout(1500); // the game view's own history rises too
    await toLayout(editor, 'production');
    await activateTab(editor, 'Frame Debugger');
    const panel = editor.locator('[data-slot="frame-debugger"]');
    await panel.getByTestId('frame-debugger-capture').click();
    await expect(panel.getByTestId('frame-debugger-status')).toHaveAttribute(
      'data-status',
      'ready',
      { timeout: 20_000 },
    );
    const names = await panel
      .getByTestId('frame-debugger-pass')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-pass')!));
    expect(names.filter((n) => n.startsWith('post:'))).toEqual([
      'post:flat',
      'post:scanlines',
      'post:rise',
    ]);
    await panel.getByTestId('frame-debugger-open-large').click();
    const large = editor.locator('[data-slot="frame-debugger-view"]');
    await large.locator('[data-pass="post:rise"]').click();
    await expect(large.locator('[data-pass="post:rise"]').first()).toContainText('Post · rise');
    await expect(large.getByTestId('frame-debugger-file')).toHaveText('post/rise.post.json');
    await expect(large.getByTestId('frame-debugger-fn')).toHaveText('post.rise');
    const box = (await large.getByTestId('frame-debugger-canvas').boundingBox())!;
    await editor.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await expect
      .poll(async () => {
        const v = await large.getByTestId('frame-debugger-readout').getAttribute('data-values');
        return v ? (JSON.parse(v) as number[]).slice(0, 3).map((x) => Number(x).toFixed(2)) : null;
      })
      .toEqual(['1.00', '1.00', '1.00']);
    // G5P7: the Render Graph panel says where the pass is and why one does not run
    pass('scanlines', 'scanlines.glsl', { point: 'final', enabled: false });
    pass('nofile', 'nofile.glsl', { point: 'beforeBloom', priority: 3 });
    await menuShowPanel(app.hook, 'render-graph');
    const graphRow = (id: string) =>
      editor.locator(`[data-testid="render-graph-pass"][data-pass="post:${id}"]`);
    await expect(graphRow('rise')).toContainText('final, priority 20', { timeout: 15_000 });
    await expect(graphRow('rise')).toHaveAttribute('data-status', '');
    await expect(graphRow('scanlines')).toHaveAttribute('data-status', 'off');
    await expect(graphRow('nofile')).toContainText('beforeBloom, priority 3');
    await expect(graphRow('nofile')).toContainText('no file post/nofile.glsl');
    const failed = await page.evaluate(() => window.__renderRiffTest!.graph.stats().failedPasses);
    expect(failed).toEqual([]);
  } finally {
    await app.close();
    rmSync(sketchRoot, { recursive: true, force: true });
  }
});
