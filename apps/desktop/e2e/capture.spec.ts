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

/** U08 / decision 0042: the iPhone panel (id `source`, Production's left group). */
const sourcePanel = () => editor.locator('[data-slot="source-panel"]');
const sourceBtn = (id: 'play' | 'pause' | 'stop' | 'input-live' | 'input-clip' | 'input-none') =>
  sourcePanel().getByTestId(`source-${id}`);
async function showSource(): Promise<void> {
  await activateTab(editor, 'iPhone');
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
  // decision 0042: the input is the panel's (no Source chip in the header any more)
  await expect(sourcePanel()).toHaveAttribute('data-source', 'none');
  await expect(editor.getByTestId('chip-source')).toHaveCount(0);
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

test('decision 0042: a link that fails gives the header an iPhone chip that opens the iPhone panel; none while the link is fine', async () => {
  // a good link first: no chip (an earlier test's sender went away before its disconnect, so the
  // error chip of that lost link may still be up; a good connect clears it)
  const sender = await startSender([]);
  try {
    await connect(sender.port);
    await expect.poll(async () => (await status())?.state, { timeout: 30_000 }).toBe('connected');
    await expect(editor.getByTestId('chip-iphone')).toHaveCount(0);
    await page.evaluate(() => window.api!.capture.disconnect());
    await expect.poll(async () => (await status())?.state, { timeout: 15_000 }).toBe('idle');
    await expect(editor.getByTestId('chip-iphone')).toHaveCount(0);
  } finally {
    stopSender(sender);
  }
  // nothing listens on this port: the link keeps retrying with an error
  const closed = await freePort();
  await activateTab(editor, 'Project');
  await expect(sourcePanel()).toBeHidden();
  await connect(closed);
  await expect
    .poll(async () => (await status())?.lastError ?? null, { timeout: 15_000 })
    .not.toBeNull();
  const chip = editor.getByTestId('header').getByTestId('chip-iphone');
  await expect(chip).toBeVisible({ timeout: 10_000 });
  // a button (decision 0042 §2), unlike a status chip
  expect(await chip.evaluate((el) => el.tagName)).toBe('BUTTON');
  await expect(chip).toHaveAttribute('data-tip', /^iPhone: (connecting|reconnecting|disconnected)/);
  expect((await chip.boundingBox())!.height).toBeGreaterThanOrEqual(18); // K1
  await chip.click();
  await expect(sourcePanel()).toBeVisible();
  await expect(sourcePanel().getByTestId('source-link')).toHaveText(/connecting|disconnected/);
  // the link is dropped by afterEach; the next test's good connect clears the error (and the chip)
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

    // decision 0042: the capture bar is gone; its Link chip and Record are the iPhone panel's
    const bar = sourcePanel();
    await showSource();
    // U08: the playback controls are the iPhone panel's; none of them shifts
    const targets = {
      link: bar.getByTestId('source-link'),
      record: bar.getByTestId('source-record'),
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
    // CF1: Loop acts on the running clip
    const looping = () =>
      page.evaluate(
        () =>
          new Promise<boolean | undefined>((done) => {
            const off = window.api!.capture.onStatus((s) => {
              off();
              done(s.playback?.loop);
            });
          }),
      );
    await expect(targets.loop).toBeChecked();
    await targets.loop.click();
    await expect(targets.loop).not.toBeChecked();
    await expect.poll(looping).toBe(false);
    await targets.loop.click();
    await expect(targets.loop).toBeChecked();
    await expect.poll(looping).toBe(true);
    await expect(targets.seek).toBeEnabled();
    await expect(sourcePanel()).toHaveAttribute('data-source', 'clip');
    const playing = await measure();
    if (shot) await bar.screenshot({ path: `${shot}-playing.png` });
    await page.evaluate(() => window.api!.capture.pausePlayback(true));
    await expect(targets.position).toContainText('paused');
    await expect(sourcePanel()).toHaveAttribute('data-source', 'clip');
    const paused = await measure();

    for (const state of [playing, paused]) {
      for (const k of Object.keys(idle)) {
        for (const d of ['x', 'y', 'width', 'height'] as const)
          expect(Math.abs(state[k]![d] - idle[k]![d]), `${k}.${d}`).toBeLessThanOrEqual(1);
      }
    }
    // The panel never overflows its box sideways (decision 0042: the Link / Record rows the
    // capture bar had wrap inside the panel); nothing sticks out of it.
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
    await showSource();
    // decision 0042: the Link chip (capture-conn) and Record moved from the capture bar into the
    // iPhone panel. The detail line comes and goes, so it is not a fixed target; what is below it
    // (Record, the input, the playback) must not move when it does.
    const chip = sourcePanel().locator('[data-slot="capture-conn"]');
    const targets = {
      chip,
      record: sourcePanel().getByTestId('source-record'),
      live: sourceBtn('input-live'),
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
    await expect(chip).toHaveText(/disconnected|not connected/, { timeout: 15_000 });
    const before = await measure();

    await connect(sender.port);
    await expect(chip).toHaveText(/connected · \d+ fps/, { timeout: 30_000 });
    expectSame(before, await measure(), 'connected');

    await page.evaluate(() => window.api!.capture.disconnect());
    await expect(chip).toHaveText(/disconnected|not connected/, { timeout: 15_000 });
    expectSame(before, await measure(), 'disconnected again');
  } finally {
    stopSender(sender);
  }
});

// Last in the file: `stats.reconnects` counts every connect after the app's first one
// (shared/capture.ts), and the reconnect test above expects to be the second connect.
test('U08: iPhone panel: Play starts the NEWEST clip looped, Pause / Resume, Stop; the input switch; no header chip while the link is fine', async () => {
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
    const position = sourcePanel().getByTestId('source-position');
    // decision 0042: the input is the panel's; the header has no iPhone chip while the link is up
    const input = sourcePanel();
    await expect(input).toHaveAttribute('data-source', 'live');
    await expect(editor.getByTestId('chip-iphone')).toHaveCount(0);
    await expect(editor.getByTestId('chip-source')).toHaveCount(0);
    await expect(sourceBtn('input-live')).toHaveAttribute('aria-pressed', 'true');
    // the iPhone panel and the Project panel's Recordings section list the same recordings (one shared list)
    await expect(sourcePanel().locator(`[data-file="${newer}"]`)).toHaveCount(1);
    await expect(sourcePanel().locator(`[data-file="${older}"]`)).toHaveCount(1);

    await sourceBtn('play').click();
    await expect.poll(async () => (await status())?.playback?.file).toBe(newer);
    expect((await status())!.playback!.loop).toBe(true);
    await expect(position).toContainText('playing');
    await expect(input).toHaveAttribute('data-source', 'clip');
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
    await expect(input).toHaveAttribute('data-source', 'live');

    // the input switch: a chosen older clip, back to live, then none (drops the link)
    await sourcePanel().locator(`[data-file="${older}"]`).click();
    await sourceBtn('input-clip').click();
    await expect.poll(async () => (await status())?.playback?.file).toBe(older);
    await sourceBtn('input-live').click();
    await expect.poll(async () => (await status())?.playback?.active).toBe(false);
    await expect(input).toHaveAttribute('data-source', 'live');
    await sourceBtn('input-none').click();
    await expect.poll(async () => (await status())?.state).toBe('idle');
    await expect(input).toHaveAttribute('data-source', 'none');
    await expect(sourceBtn('input-none')).toHaveAttribute('aria-pressed', 'true');
  } finally {
    // disconnect before the sender goes away: otherwise the link retries it and the reconnect
    // counter the next test reads has grown already
    await page.evaluate(() => window.api!.capture.disconnect().catch(() => undefined));
    stopSender(sender);
  }
});
