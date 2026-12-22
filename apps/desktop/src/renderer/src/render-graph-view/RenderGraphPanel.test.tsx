// @vitest-environment jsdom
// F3-4: the Render graph panel on the page's real wiring (engine client cache, panel presence):
// describe only while the panel is shown, the table (queues, per-view GPU cells, W / R use cells,
// buffer columns behind a toggle), errors / warnings, view bands, details and the legend.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerCommand } from '../commands/registry';
import { getWindowCommands } from '../commands/window-commands';
import { resetFrameDebuggerForTest, getFrameDebugger } from '../frame-debugger/store';
import { setEngineClient } from '../host/engine-client';
import type { EngineClient } from '../host/transport';
import { setPanelPresences, type PanelPresence } from '../shell/panel-presence';
import type { HostGraphJSON } from './model';
import { RenderGraphPanel } from './RenderGraphPanel';
import { registerRenderGraphCommands } from './commands';
import { pageFrameDebugger, pageRenderGraph } from './page';
import { resetRenderGraphForTest } from './store';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const graph = (): HostGraphJSON => ({
  version: 1,
  queues: ['opaque', 'post'],
  resources: [
    {
      kind: 'texture',
      name: 'color',
      format: 'rgba16float',
      size: { scale: 1 },
      mips: 1,
      usage: ['render'],
      scope: 'view',
      external: false,
    },
    { kind: 'buffer', name: 'lights', size: 64, usage: ['storage'], scope: 'global' },
  ],
  passes: [
    {
      name: 'geometry',
      queue: 'opaque',
      reads: ['lights'],
      writes: ['color'],
      views: null,
      enabled: true,
      failed: false,
      source: { shaders: [{ language: 'wgsl', path: 'packages/x/geometry.wgsl' }] },
    },
    {
      name: 'bloom',
      queue: 'post',
      reads: ['color'],
      writes: [],
      views: null,
      enabled: true,
      failed: true,
      error: { phase: 'encode', message: 'boom', count: 3 },
    },
    {
      name: 'tonemap',
      queue: 'post',
      reads: ['color'],
      writes: [],
      views: null,
      enabled: true,
      failed: false,
    },
  ],
  views: [
    {
      name: 'game',
      resolution: { width: 1920, height: 1080 },
      scale: 1,
      renderSize: { width: 1920, height: 1080 },
      queues: null,
      exclude: [],
      passes: ['geometry', 'tonemap'],
      activeScale: 0.75,
      active: { x: 0, y: 0, width: 1440, height: 810 },
      ranLastFrame: true,
      divisor: 1,
      dynamic: true,
    },
    {
      name: 'scene',
      resolution: { width: 800, height: 600 },
      scale: 1,
      renderSize: { width: 800, height: 600 },
      queues: ['opaque'],
      exclude: [],
      passes: ['geometry'],
      ranLastFrame: true,
      divisor: 1,
      dynamic: false,
    },
  ],
  issues: {
    errors: [],
    warnings: ['view game: pass tonemap reads color before any pass writes it'],
  },
});

type Handler = (e: unknown) => void;

/** A fake engine client: counts `graph.describe`, lets the test emit `hud.tick`. */
function fakeClient() {
  const handlers = new Map<string, Set<Handler>>();
  const calls = { describe: 0, capture: 0 };
  const client = {
    on: (type: string, cb: Handler) => {
      let s = handlers.get(type);
      if (!s) handlers.set(type, (s = new Set()));
      s.add(cb);
      return () => s.delete(cb);
    },
    request: async (type: string) => {
      if (type === 'frameDebugger.capture') {
        calls.capture++;
        return {
          passes: [
            { name: 'geometry', queue: 'opaque', snapshots: [] },
            { name: 'tonemap', queue: 'post', snapshots: [] },
          ],
          snapshots: [],
        };
      }
      if (type !== 'graph.describe') throw new Error(`unexpected ${type}`);
      calls.describe++;
      return graph();
    },
    send: () => true,
  } as unknown as EngineClient;
  const tick = (frames: number) =>
    act(() => {
      for (const h of handlers.get('hud.tick') ?? [])
        h({
          type: 'hud.tick',
          stage3: null,
          engine: {
            host: {
              timings: {
                source: 'gpu',
                frameSpanMs: 1,
                passes: [
                  { name: 'game/geometry', gpuMs: 0.42, cpuMs: 0.1 },
                  { name: 'scene/geometry', gpuMs: 0.21, cpuMs: 0.1 },
                  // a stale mean of a pass the game view no longer runs
                  { name: 'game/bloom', gpuMs: 9.9, cpuMs: 0.1 },
                ],
              },
              viewFrames: { game: frames, scene: frames },
              panic: 'off',
              postFallback: false,
            },
          },
        });
    });
  return { client, calls, tick };
}

const presence = (p: PanelPresence) => act(() => setPanelPresences(new Map([['render-graph', p]])));

const flush = () => act(async () => await new Promise((r) => setTimeout(r, 0)));

let host: HTMLDivElement;
let root: Root;
const q = (sel: string) => host.querySelector<HTMLElement>(sel);
const qa = (sel: string) => [...host.querySelectorAll<HTMLElement>(sel)];

beforeEach(() => {
  resetRenderGraphForTest();
  resetFrameDebuggerForTest();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  setPanelPresences(new Map());
  document.body.innerHTML = '';
});

describe('RenderGraphPanel: describe only while shown', () => {
  it('sends nothing while closed or hidden, even on hud ticks', async () => {
    const f = fakeClient();
    setEngineClient(f.client);
    presence('closed');
    act(() => root.render(<RenderGraphPanel />));
    for (let i = 0; i < 6; i++) f.tick(i);
    presence('hidden');
    for (let i = 0; i < 6; i++) f.tick(i);
    await flush();
    expect(f.calls.describe).toBe(0);

    presence('shown');
    await flush();
    expect(f.calls.describe).toBe(1);
    f.tick(10);
    f.tick(20);
    await flush();
    expect(f.calls.describe).toBe(2);

    presence('closed');
    for (let i = 0; i < 6; i++) f.tick(i);
    await flush();
    expect(f.calls.describe).toBe(2);
  });
});

describe('RenderGraphPanel: the table', () => {
  async function shown() {
    const f = fakeClient();
    setEngineClient(f.client);
    presence('shown');
    act(() => root.render(<RenderGraphPanel />));
    await flush();
    f.tick(0);
    f.tick(15);
    await flush();
    return f;
  }

  it('rows by queue, per-view cells with GPU means and reasons, W / R cells', async () => {
    await shown();
    expect(qa('tbody[data-queue-group]').map((g) => g.dataset.queueGroup)).toEqual([
      'opaque',
      'post',
    ]);
    expect(qa('[data-testid="render-graph-pass"]').map((r) => r.dataset.pass)).toEqual([
      'geometry',
      'bloom',
      'tonemap',
    ]);
    const cell = (pass: string, view: string) =>
      q(`[data-pass="${pass}"] [data-testid="render-graph-cell"][data-view="${view}"]`)!;
    expect(cell('geometry', 'game').textContent).toBe('0.42');
    expect(cell('geometry', 'scene').textContent).toBe('0.21');
    // failed pass: no stale time, the reason as state
    expect(cell('bloom', 'game').dataset.state).toBe('failed');
    expect(cell('bloom', 'game').textContent).toBe('—');
    expect(cell('tonemap', 'scene').dataset.state).toBe('queue-off');
    const use = (pass: string, res: string) =>
      q(`[data-pass="${pass}"] [data-testid="render-graph-use"][data-resource="${res}"]`)!;
    expect(use('geometry', 'color').dataset.access).toBe('W');
    expect(use('tonemap', 'color').dataset.access).toBe('R');
    expect(q('[data-pass="bloom"] [data-testid="render-graph-error"]')!.textContent).toBe(
      'encode: boom (x3)',
    );
    expect(q('[data-pass="tonemap"] [data-testid="render-graph-warning"]')!.textContent).toMatch(
      /reads color before any pass writes it/,
    );
  });

  // UIF1: the time columns keep their width as the numbers change (jsdom has no layout: the
  // classes that carry the width and the CSS that gives it are asserted)
  it('every time column (header and cells) carries the fixed-width class; the CSS sets a min width and tabular numbers', async () => {
    await shown();
    const headers = qa('thead th').filter((h) => !h.classList.contains('rr-rg-name'));
    const timeHeaders = headers.filter(
      (h) => h.dataset.testid === 'render-graph-view-col' || h.textContent === 'compute',
    );
    expect(timeHeaders.map((h) => h.textContent)).toEqual(['game', 'scene', 'compute']);
    for (const h of timeHeaders) expect(h.classList.contains('rr-rg-num')).toBe(true);
    const cells = qa('[data-testid="render-graph-cell"]');
    expect(cells.length).toBeGreaterThan(0);
    // a number, a dash and an empty compute cell all sit in the same class
    for (const c of cells) expect(c.classList.contains('rr-rg-num')).toBe(true);
    for (const row of qa('[data-testid="render-graph-pass"]'))
      expect(row.querySelectorAll('td.rr-rg-num')).toHaveLength(3);
    const css = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), 'render-graph.css'),
      'utf8',
    );
    expect(css).toMatch(/\.rr-rg-table\s*\{[^}]*font-variant-numeric:\s*tabular-nums/);
    expect(css).toMatch(/\.rr-rg-num\s*\{[^}]*min-width:\s*var\(--vj-size-rg-num\)/);
    expect(css).toMatch(/\.rr-rg-use\s*\{[^}]*min-width:\s*var\(--vj-size-rg-use\)/);
  });

  it('buffer columns are hidden until the toggle is on', async () => {
    await shown();
    const resources = () =>
      qa('[data-testid="render-graph-resource"]').map((c) => c.dataset.resource);
    expect(resources()).toEqual(['color']);
    act(() => q('[data-testid="render-graph-buffers"]')!.click());
    expect(resources()).toEqual(['color', 'lights']);
  });

  it('view bands: size, fps, dynamic resolution with the active rect; Scene view not scaled', async () => {
    await shown();
    const game = q('[data-testid="render-graph-view"][data-view="game"]')!;
    expect(game.textContent).toContain('1920x1080');
    expect(game.textContent).toContain('1440x810 / 1920x1080, 0.75');
    expect(game.textContent).toMatch(/\d+ fps/);
    const scene = q('[data-testid="render-graph-view"][data-view="scene"]')!;
    expect(scene.dataset.dynamic).toBe('not-applicable');
    expect(scene.textContent).toContain('dynamic resolution does not apply');
  });

  // the fps and dynamic-resolution text keep their width so later bands do not shift (jsdom has
  // no layout: the classes and the CSS that gives the width are asserted)
  it('view bands: fps and the dynamic text carry the fixed-width classes', async () => {
    await shown();
    const game = q('[data-testid="render-graph-view"][data-view="game"]')!;
    expect(game.querySelector('.rr-rg-fps')?.textContent).toMatch(/fps$/);
    expect(game.querySelector('.rr-rg-dyn')?.textContent).toContain('1440x810 / 1920x1080, 0.75');
    const scene = q('[data-testid="render-graph-view"][data-view="scene"]')!;
    expect(scene.querySelector('.rr-rg-dyn')).toBeNull();
    const css = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), 'render-graph.css'),
      'utf8',
    );
    expect(css).toMatch(/\.rr-rg-fps\s*\{[^}]*min-width:\s*var\(--vj-size-rg-fps\)/);
    expect(css).toMatch(/\.rr-rg-dyn\s*\{[^}]*min-width:\s*var\(--vj-size-rg-dyn\)/);
  });

  it('selecting a pass shows its details (views, source); the legend is there', async () => {
    await shown();
    act(() => q('[data-pass="geometry"] button')!.click());
    const d = q('[data-testid="render-graph-details"]')!;
    expect(d.dataset.pass).toBe('geometry');
    expect(q('[data-testid="render-graph-shader"]')!.textContent).toContain(
      'packages/x/geometry.wgsl',
    );
    expect(qa('[data-testid="render-graph-detail-view"]').map((x) => x.textContent)).toEqual([
      'game: ran, 0.42 ms',
      'scene: ran, 0.21 ms',
    ]);
    expect(q('[data-pass="geometry"]')!.getAttribute('aria-selected')).toBe('true');
    expect(q('[data-testid="render-graph-legend"]')!.textContent).toMatch(/not memory reuse/);
  });
});

describe('RenderGraphPanel: Frame Debugger link (F3-5)', () => {
  const shows: unknown[] = [];
  let off: () => void = () => {};
  let offShow: () => void = () => {};
  beforeEach(() => {
    shows.length = 0;
    offShow = registerCommand(getWindowCommands(), {
      id: 'panel.show',
      title: 'Show panel',
      run: (a) => void shows.push(a),
    });
    off = registerRenderGraphCommands(getWindowCommands(), pageRenderGraph, pageFrameDebugger);
  });
  afterEach(() => {
    off();
    offShow();
  });

  async function shown() {
    const f = fakeClient();
    setEngineClient(f.client);
    presence('shown');
    act(() => root.render(<RenderGraphPanel />));
    await flush();
    return f;
  }
  const btn = (pass: string) =>
    q(`[data-pass="${pass}"] [data-testid="render-graph-open-fd"]`) as HTMLButtonElement;

  it('is enabled for passes the game view runs, disabled with the reason for the others', async () => {
    await shown();
    expect(btn('geometry').disabled).toBe(false);
    expect(btn('tonemap').disabled).toBe(false);
    // bloom failed in game
    expect(btn('bloom').disabled).toBe(true);
    expect(btn('bloom').dataset.reason).toMatch(/game view only.*pass failed/);
  });

  it('UIF1: the pass name and the button are two controls in one flex row; the CSS truncates the name and keeps the button at the right end', async () => {
    await shown();
    const row = q('[data-pass="geometry"] .rr-rg-passrow')!;
    const [name, fd] = Array.from(row.children) as HTMLElement[];
    expect(name!.tagName).toBe('BUTTON');
    expect(name!.textContent).toBe('geometry');
    expect(fd!.dataset.testid).toBe('render-graph-open-fd');
    expect(fd!.textContent).toBe('Frame Debugger');
    const css = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), 'render-graph.css'),
      'utf8',
    );
    expect(css).toMatch(/\.rr-rg-passrow\s*\{[^}]*display:\s*flex[^}]*gap:\s*var\(--vj-space-3\)/);
    expect(css).toMatch(/\.rr-rg-passname\s*\{[^}]*max-width:\s*var\(--vj-size-slot-wide\)/);
    expect(css).toMatch(/\.rr-rg-fd\s*\{[^}]*flex:\s*none[^}]*margin-left:\s*auto/);
  });

  it('click: shows the Frame Debugger, captures once, selects the pass by name', async () => {
    const f = await shown();
    act(() => btn('tonemap').click());
    await flush();
    expect(shows).toContainEqual({ id: 'frame-debugger' });
    expect(f.calls.capture).toBe(1);
    expect(getFrameDebugger().state.selected).toBe(1);
    expect(q('[data-testid="render-graph-notice"]')).toBeNull();
  });

  it('a pass the capture lacks gives a message in the panel', async () => {
    const f = await shown();
    // geometry is in the graph and run by game, but the capture does not list it
    const orig = f.client.request;
    (f.client as unknown as { request: unknown }).request = async (t: string, a: unknown) =>
      t === 'frameDebugger.capture'
        ? { passes: [{ name: 'tonemap', queue: 'post', snapshots: [] }], snapshots: [] }
        : orig(t as never, a as never);
    act(() => btn('geometry').click());
    await flush();
    expect(q('[data-testid="render-graph-notice"]')!.textContent).toMatch(
      /geometry.*not in the captured frame/,
    );
  });

  it('the command refuses a pass the game view does not run, without a capture', async () => {
    const f = await shown();
    const res = await (getWindowCommands()
      .commands.get('renderGraph.openInFrameDebugger')!
      .run({ pass: 'bloom' }) as Promise<{
      ok: boolean;
      message: string;
    }>);
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/bloom.*not run by the game view/);
    expect(f.calls.capture).toBe(0);
  });
});
