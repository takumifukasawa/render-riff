// Stage-2 capture E2E (S09): fake iPhone sender -> capture utility -> renderer, with recording,
// loop playback, live resume, reconnect and clock offset. No iPhone needed. Uses a temp userData
// dir so the real recordings directory is untouched. Run: npm run test:e2e -w @render-riff/desktop
import { electronBgExecutable } from '../../../scripts/electron-bg.mjs';
import { e2eLaunchArgs, e2eLaunchEnv } from '../../../scripts/e2e-launch.mjs';
import {
  _electron as electron,
  test,
  expect,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {} from '../src/renderer/src/preload-check'; // Window.api typing
import type { CaptureStatus } from '../src/shared/capture';
import type { CaptureLogEntry } from '../src/renderer/src/live/test-hooks';
import { seedSketchRoot } from './sketch-root';
import { appPages } from './fixtures';
import { activateTab } from './ui';

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(appDir, '../..');

let app: ElectronApplication;
/** T411: the OUTPUT window (engine hooks, canvases) and the EDITOR window (HUD, keys). */
let page: Page;
let editor: Page;
let userData: string;
const senders: ChildProcess[] = [];

async function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = createServer();
    s.once('error', rej);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => res(port));
    });
  });
}

async function startSender(args: string[]): Promise<{ port: number; proc: ChildProcess }> {
  const port = await freePort();
  const proc = spawn(
    process.execPath,
    [
      join(repoRoot, 'scripts/fake-sender.mjs'),
      '--port',
      String(port),
      '--no-bonjour',
      '--quiet',
      ...args,
    ],
    { cwd: repoRoot, stdio: 'ignore' },
  );
  senders.push(proc);
  // Wait until the port accepts connections.
  const deadline = Date.now() + 40_000; // tsx cold start of the sender is slow under host load
  for (;;) {
    const ok = await new Promise<boolean>((res) => {
      import('node:net').then(({ connect }) => {
        const c = connect(port, '127.0.0.1');
        c.once('connect', () => (c.destroy(), res(true)));
        c.once('error', () => res(false));
      });
    });
    if (ok) return { port, proc };
    if (Date.now() > deadline) throw new Error('fake sender did not start');
    await new Promise((r) => setTimeout(r, 100));
  }
}
function stopSender(s: { proc: ChildProcess }): void {
  s.proc.kill();
}

const frames = (): Promise<CaptureLogEntry[]> =>
  page.evaluate(() => window.__renderRiffTest!.capture.frames());
const status = (): Promise<CaptureStatus | null> =>
  page.evaluate(() => (window as unknown as { __capStatus?: CaptureStatus }).__capStatus ?? null);

async function connect(port: number): Promise<void> {
  // Drop the previous test's status so polls only see this connection.
  await page.evaluate(() => delete (window as unknown as { __capStatus?: unknown }).__capStatus);
  await page.evaluate(
    (p) => window.api!.capture.connect({ kind: 'tcp', host: '127.0.0.1', port: p }),
    port,
  );
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'render-riff-e2e-'));
  app = await electron.launch({
    args: e2eLaunchArgs(userData),
    cwd: appDir,
    executablePath: electronBgExecutable({ quiet: true }) ?? undefined,
    env: {
      ...process.env,
      ...e2eLaunchEnv(appDir),
      RENDER_RIFF_BACKGROUND: '1',
      RENDER_RIFF_SKETCH_ROOT: seedSketchRoot(join(userData, 'e2e-sketches')),
    } as Record<string, string>,
  });
  ({ output: page, editor } = await appPages(app));
  await page.waitForFunction(() => window.__renderRiffTest !== undefined, null, {
    timeout: 45_000,
  });
  await page.evaluate(() => {
    window.api!.capture.onStatus((s) => {
      (window as unknown as { __capStatus: unknown }).__capStatus = s;
    });
  });
});

test.afterAll(async () => {
  for (const s of senders) s.kill();
  await app?.close();
  if (userData) rmSync(userData, { recursive: true, force: true });
});

test.afterEach(async () => {
  await page.evaluate(() => window.api!.capture.stopPlayback().catch(() => undefined));
  await page.evaluate(() => window.api!.capture.disconnect().catch(() => undefined));
});

/** Records ~`n` frames of the connected sender; returns the clip file. */
async function recordClip(n: number): Promise<string> {
  await page.evaluate(() => window.api!.capture.startRecording({ maxSeconds: 30 }));
  const recStart = (await frames()).length;
  await expect
    .poll(async () => (await frames()).length - recStart, { timeout: 30_000 })
    .toBeGreaterThanOrEqual(n);
  const stopped = await page.evaluate(() => window.api!.capture.stopRecording());
  expect(stopped.file).toBeTruthy();
  return stopped.file!;
}

/** U08: the Source panel (Production's left group; the transport left the header). */
const sourcePanel = () => editor.locator('[data-slot="source-panel"]');
const sourceBtn = (id: 'play' | 'pause' | 'stop' | 'input-live' | 'input-clip' | 'input-none') =>
  sourcePanel().getByTestId(`source-${id}`);
async function showSource(): Promise<void> {
  await activateTab(editor, 'Source');
  await expect(sourcePanel()).toBeVisible();
}

test('U08: Source Play with no recordings says so in the panel and the console (nothing starts)', async () => {
  // first test of the file: the temp userData has no clips yet
  expect(await page.evaluate(() => window.api!.capture.listRecordings())).toEqual([]);
  await showSource();
  await expect(sourcePanel().getByTestId('source-no-clips')).toBeVisible();
  await sourceBtn('play').click();
  await expect(sourcePanel().getByTestId('source-error')).toContainText('nothing to play');
  await expect(
    editor.getByTestId('console-line').filter({ hasText: 'nothing to play' }),
  ).toHaveCount(1);
  // the input switch says the same for "Recorded clip"
  await sourceBtn('input-clip').click();
  await expect(sourcePanel().getByTestId('source-position')).toHaveText('stopped');
  // UI12: the chip may be shortened to "Source" in a narrow header: its tooltip has the full text
  await expect(editor.getByTestId('chip-source')).toHaveAttribute(
    'data-tip',
    /^Source: none(\.| \()/,
  );
  expect((await status())?.playback?.active ?? false).toBe(false);
});

test('receive, record, loop playback, stop -> live resumes', async () => {
  const sender = await startSender([]);
  try {
    await connect(sender.port);
    const start = (await frames()).length;
    // Frame-count based (not a fixed 3 s): a loaded host delivers fewer frames per second.
    await expect
      .poll(async () => (await frames()).length - start, { timeout: 30_000 })
      .toBeGreaterThanOrEqual(50);
    const live = (await frames()).slice(start);
    for (let i = 1; i < live.length; i++) expect(live[i]!.id).toBeGreaterThan(live[i - 1]!.id);
    for (const f of live) {
      expect(f.source).toBe('live');
      for (const name of ['rgb', 'depth', 'confidence', 'personMask'])
        expect(f.sections).toContain(name);
    }
    expect((await status())?.link).toBe('wifi');

    // Record ~2 s.
    const rec = await page.evaluate(() => window.api!.capture.startRecording({ maxSeconds: 30 }));
    expect(rec.active).toBe(true);
    const recStart = (await frames()).length;
    await expect
      .poll(async () => (await frames()).length - recStart, { timeout: 30_000 })
      .toBeGreaterThanOrEqual(40);
    const stopped = await page.evaluate(() => window.api!.capture.stopRecording());
    expect(stopped.active).toBe(false);
    expect(stopped.frames).toBeGreaterThan(20);
    const clips = await page.evaluate(() => window.api!.capture.listRecordings());
    const clip = clips.find((c) => c.file === stopped.file);
    expect(clip).toBeTruthy();

    // Loop playback: recorded frames arrive, ids wrap, live is paused.
    const beforePlay = (await frames()).length;
    const pb = await page.evaluate(
      (file) => window.api!.capture.play({ file, loop: true }),
      clip!.file,
    );
    expect(pb.active).toBe(true);
    await expect
      .poll(
        async () => {
          const rec = (await frames()).slice(beforePlay).filter((f) => f.source === 'recorded');
          let wraps = 0;
          for (let i = 1; i < rec.length; i++) if (rec[i]!.id < rec[i - 1]!.id) wraps++;
          return wraps;
        },
        { timeout: 15_000 },
      )
      .toBeGreaterThanOrEqual(1);
    const during = (await frames()).slice(beforePlay);
    const firstRec = during.findIndex((f) => f.source === 'recorded');
    expect(firstRec).toBeGreaterThanOrEqual(0);
    expect(during.slice(firstRec).every((f) => f.source === 'recorded')).toBe(true);

    // Stop playback: live resumes with ids continuing to increase.
    const lastLiveId = [...(await frames())].reverse().find((f) => f.source === 'live')!.id;
    await page.evaluate(() => window.api!.capture.stopPlayback());
    const afterStop = (await frames()).length;
    await expect
      .poll(
        async () => (await frames()).slice(afterStop).filter((f) => f.source === 'live').length,
        {
          timeout: 10_000,
        },
      )
      .toBeGreaterThanOrEqual(15);
    const resumed = (await frames()).slice(afterStop).filter((f) => f.source === 'live');
    expect(resumed[0]!.id).toBeGreaterThan(lastLiveId);
    for (let i = 1; i < resumed.length; i++)
      expect(resumed[i]!.id).toBeGreaterThan(resumed[i - 1]!.id);

    // Clean up the clip this test created (userData is a temp dir too).
    await page.evaluate(() => window.api!.capture.disconnect());
  } finally {
    stopSender(sender);
  }
});

test('reconnect: drop + overlap -> no duplicate ids delivered', async () => {
  const sender = await startSender(['--drop-after', '40', '--overlap', '3']);
  try {
    const start = (await frames()).length;
    await connect(sender.port);
    await expect
      .poll(async () => (await status())?.stats.reconnects ?? 0, { timeout: 30_000 })
      .toBeGreaterThanOrEqual(2);
    const got = (await frames()).slice(start).filter((f) => f.source === 'live');
    expect(got.length).toBeGreaterThan(40);
    for (let i = 1; i < got.length; i++) expect(got[i]!.id).toBeGreaterThan(got[i - 1]!.id);
    expect(new Set(got.map((f) => f.id)).size).toBe(got.length);
  } finally {
    stopSender(sender);
  }
});

test('clock offset follows the device clock skew', async () => {
  const sender = await startSender(['--clock-skew', '50000']);
  try {
    await connect(sender.port);
    // Converge: a status from the previous (unskewed) session may still be in flight at first.
    await expect
      .poll(
        async () => {
          const off = (await status())?.stats.clockOffsetMs;
          return off == null ? Infinity : Math.abs(off - 50000);
        },
        { timeout: 15_000 },
      )
      .toBeLessThan(20);
  } finally {
    stopSender(sender);
  }
});

test('T317: capture controls keep their layout when playback starts', async () => {
  const sender = await startSender([]);
  try {
    await connect(sender.port);
    const start = (await frames()).length;
    await expect
      .poll(async () => (await frames()).length - start, { timeout: 30_000 })
      .toBeGreaterThanOrEqual(10);
    await page.evaluate(() => window.api!.capture.startRecording({ maxSeconds: 30 }));
    const recStart = (await frames()).length;
    await expect
      .poll(async () => (await frames()).length - recStart, { timeout: 30_000 })
      .toBeGreaterThanOrEqual(30);
    const stopped = await page.evaluate(() => window.api!.capture.stopRecording());

    const bar = editor.locator('[data-slot="capture-controls"]');
    await showSource();
    // U08: the playback controls are the Source panel's; neither it nor the bar shifts
    const targets = {
      bar,
      record: bar.getByRole('button', { name: /^(Record|Stop rec)$/ }),
      live: sourceBtn('input-live'),
      clip: sourceBtn('input-clip'),
      none: sourceBtn('input-none'),
      loop: sourcePanel().getByTestId('source-loop'),
      play: sourceBtn('play'),
      pause: sourceBtn('pause'),
      stop: sourceBtn('stop'),
      seek: sourcePanel().getByTestId('source-seek'),
      position: sourcePanel().getByTestId('source-position'),
    };
    const measure = async () => {
      const out: Record<string, { x: number; y: number; width: number; height: number }> = {};
      for (const [k, loc] of Object.entries(targets)) {
        const b = await loc.boundingBox();
        expect(b, k).not.toBeNull();
        out[k] = b!;
      }
      return out;
    };
    const file = stopped.file!;
    const row = sourcePanel().locator(`[data-file="${file}"]`);
    await expect(row).toHaveCount(1); // listed again when the recording ended
    await row.click();
    await expect(row).toHaveAttribute('aria-pressed', 'true');
    const shot = process.env.T317_SHOT; // optional: save before/after screenshots of the bar
    if (shot) await bar.screenshot({ path: `${shot}-idle.png` });
    const idle = await measure();

    await page.evaluate((f) => window.api!.capture.play({ file: f, loop: true }), file);
    await expect(targets.position).toContainText('playing');
    await expect(targets.seek).toBeEnabled();
    await expect(editor.getByTestId('chip-source')).toHaveAttribute(
      'data-tip',
      /^Source: Clip ▶ \d+:\d\d(\.| \()/,
    );
    const playing = await measure();
    if (shot) await bar.screenshot({ path: `${shot}-playing.png` });
    await page.evaluate(() => window.api!.capture.pausePlayback(true));
    await expect(targets.position).toContainText('paused');
    await expect(editor.getByTestId('chip-source')).toHaveAttribute(
      'data-tip',
      /^Source: Clip paused \d+:\d\d(\.| \()/,
    );
    const paused = await measure();

    for (const state of [playing, paused]) {
      for (const k of Object.keys(idle)) {
        for (const d of ['x', 'y', 'width', 'height'] as const)
          expect(Math.abs(state[k]![d] - idle[k]![d]), `${k}.${d}`).toBeLessThanOrEqual(1);
      }
    }
    // The bar never overflows its box. U07: it wraps onto more rows when the Code panel is
    // narrower than one row (before U07 it stayed one 32 px row and cut the controls off on the
    // right); its height is the same in every state (checked above), nothing sticks out of it.
    const fit = await bar.evaluate((el) => {
      const b = el.getBoundingClientRect();
      const out = [...el.querySelectorAll('button, input, select')]
        .map((c) => c.getBoundingClientRect())
        .filter((r) => r.width > 0 && (r.left < b.left - 0.5 || r.right > b.right + 0.5));
      return { over: el.scrollWidth - el.clientWidth, out: out.length };
    });
    expect(fit).toEqual({ over: 0, out: 0 });
  } finally {
    stopSender(sender);
  }
});

test('T319: the connection chip has a fixed-width slot: controls never shift on connect/disconnect', async () => {
  const sender = await startSender([]);
  try {
    const bar = editor.locator('[data-slot="capture-controls"]');
    await showSource();
    const targets = {
      chip: bar.locator('[data-slot="capture-conn"]'),
      detail: bar.locator('[data-slot="capture-conn-detail"]'),
      record: bar.getByRole('button', { name: /^(Record|Stop rec)$/ }),
      // U08: the Source panel's controls (its link line changes with the connection)
      live: sourceBtn('input-live'),
      link: sourcePanel().getByTestId('source-link'),
      loop: sourcePanel().getByTestId('source-loop'),
      play: sourceBtn('play'),
      stop: sourceBtn('stop'),
      seek: sourcePanel().getByTestId('source-seek'),
    };
    const measure = async () => {
      const out: Record<string, { x: number; y: number; width: number; height: number }> = {};
      for (const [k, loc] of Object.entries(targets)) {
        const b = await loc.boundingBox();
        expect(b, k).not.toBeNull();
        out[k] = b!;
      }
      return out;
    };
    const expectSame = (
      a: Awaited<ReturnType<typeof measure>>,
      b: Awaited<ReturnType<typeof measure>>,
      what: string,
    ) => {
      for (const k of Object.keys(a))
        for (const d of ['x', 'y', 'width', 'height'] as const)
          expect(Math.abs(b[k]![d] - a[k]![d]), `${what}: ${k}.${d}`).toBeLessThanOrEqual(1);
    };

    await page.evaluate(() => window.api!.capture.disconnect().catch(() => undefined));
    await expect(targets.chip).toHaveText(/disconnected|not connected/, { timeout: 15_000 });
    const before = await measure();

    await connect(sender.port);
    await expect(targets.chip).toHaveText(/connected · \d+ fps/, { timeout: 30_000 });
    expectSame(before, await measure(), 'connected');

    await page.evaluate(() => window.api!.capture.disconnect());
    await expect(targets.chip).toHaveText(/disconnected|not connected/, { timeout: 15_000 });
    expectSame(before, await measure(), 'disconnected again');
  } finally {
    stopSender(sender);
  }
});

// Last in the file: `stats.reconnects` counts every connect after the app's first one
// (shared/capture.ts), and the reconnect test above expects to be the second connect.
test('U08: Source panel: Play starts the NEWEST clip looped, Pause / Resume, Stop; the input switch and the header chip', async () => {
  const sender = await startSender([]);
  try {
    await connect(sender.port);
    const start = (await frames()).length;
    await expect
      .poll(async () => (await frames()).length - start, { timeout: 30_000 })
      .toBeGreaterThanOrEqual(10);
    const older = await recordClip(20);
    const newer = await recordClip(20);
    // the default pick: listRecordings() is newest first
    const list = await page.evaluate(() => window.api!.capture.listRecordings());
    expect(list.map((c) => c.file).indexOf(newer)).toBe(0);
    expect(list.map((c) => c.file)).toContain(older);
    await showSource();
    const chip = editor.getByTestId('chip-source');
    const position = sourcePanel().getByTestId('source-position');
    await expect(chip).toHaveAttribute('data-tip', /^Source: Live(\.| \()/);
    await expect(sourceBtn('input-live')).toHaveAttribute('aria-pressed', 'true');
    // the Source panel and the Project panel's Recordings section list the same recordings (one shared list)
    await expect(sourcePanel().locator(`[data-file="${newer}"]`)).toHaveCount(1);
    await expect(sourcePanel().locator(`[data-file="${older}"]`)).toHaveCount(1);

    await sourceBtn('play').click();
    await expect.poll(async () => (await status())?.playback?.file).toBe(newer);
    expect((await status())!.playback!.loop).toBe(true);
    await expect(position).toContainText('playing');
    await expect(chip).toHaveAttribute('data-tip', /^Source: Clip ▶ /);
    await expect(sourceBtn('input-clip')).toHaveAttribute('aria-pressed', 'true');
    await expect(sourceBtn('play')).toBeDisabled();

    await sourceBtn('pause').click();
    await expect.poll(async () => (await status())?.playback?.paused).toBe(true);
    await expect(position).toContainText('paused');
    await expect(sourceBtn('play')).toHaveText('Resume');
    await sourceBtn('play').click(); // resume the same clip, not a new start
    await expect.poll(async () => (await status())?.playback?.paused).toBe(false);
    expect((await status())!.playback!.file).toBe(newer);

    await sourceBtn('stop').click();
    await expect.poll(async () => (await status())?.playback?.active).toBe(false);
    await expect(position).toHaveText('stopped');
    await expect(chip).toHaveAttribute('data-tip', /^Source: Live(\.| \()/);

    // the input switch: a chosen older clip, back to live, then none (drops the link)
    await sourcePanel().locator(`[data-file="${older}"]`).click();
    await sourceBtn('input-clip').click();
    await expect.poll(async () => (await status())?.playback?.file).toBe(older);
    await sourceBtn('input-live').click();
    await expect.poll(async () => (await status())?.playback?.active).toBe(false);
    await expect(chip).toHaveAttribute('data-tip', /^Source: Live(\.| \()/);
    await sourceBtn('input-none').click();
    await expect.poll(async () => (await status())?.state).toBe('idle');
    await expect(chip).toHaveAttribute('data-tip', /^Source: none(\.| \()/);
    await expect(sourceBtn('input-none')).toHaveAttribute('aria-pressed', 'true');
  } finally {
    // disconnect before the sender goes away: otherwise the link retries it and the reconnect
    // counter the next test reads has grown already
    await page.evaluate(() => window.api!.capture.disconnect().catch(() => undefined));
    stopSender(sender);
  }
});
