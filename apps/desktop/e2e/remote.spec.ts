// F5-9a (plan f5-iphone-control, row F5-9): the iPhone remote end to end across the windows, with
// the fake iPhone sender (packages/frame-format/tools/fake-sender.ts) in place of the phone.
//
// Remote input is taken from a USB link only (the session drops `remote.*` of any other link). The
// fake sender is a TCP server, so it reaches the capture utility as "USB" through a fake usbmuxd
// (src/utility/capture/testing/fake-usbmuxd.ts) that tunnels Connect to it. Main hands that socket
// to the utility only in an e2e build (unpackaged + RENDER_RIFF_E2E=1, `captureUtilityArgs`); a
// packaged app always uses the system usbmuxd, so the USB-only check itself is untouched.
//
// Flow: modules.set turns the remote plugin on, Stage 3 opens (the output then holds the frame
// port), the fake opens the remote and gets the surface of the default layout (the MIDI slots) ->
// a writes input -> params.list / remote.get show the value and lastInput -> values come back at
// ~10 Hz while it changes -> latency samples (logged `[F5-9a]`) -> a remote.json with a button:
// a press fires particles.reset once -> timeline play / stop through the action -> closing: no
// values for 1 s -> reopen, then the link drops while open: the Remote panel rows and the header
// chip say so.
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RemoteSurfaceMessage } from '@render-riff/frame-format';
import { startFakeSender, type FakeSender } from '../../../packages/frame-format/tools/fake-sender';
import { CAPTURE_DEFAULT_PORT } from '../src/shared/capture';
import type { ApiParamInfo, ParamsListResult } from '../src/shared/api/methods-params';
import type { RemoteGetResult } from '../src/shared/api/methods-remote';
import type { SceneApplyResult } from '../src/shared/api/methods-document';
import type { ApiTimelineState } from '../src/shared/api/methods-timeline';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/preload-check'; // Window.api typing
import type {} from '../src/renderer/src/stage3/test-hook'; // Window.__renderRiffStage3 typing
import { startFakeUsbmuxd } from '../src/utility/capture/testing/fake-usbmuxd';
import { testEntity } from '../../../packages/scene/src/test-builders';
import { launchApiApp } from './api-client';
import { expect, test } from './fixtures';
import { activateTab, toLayout } from './ui';

const DEVICE = 7;
const REMOTE_MODULE = 'render-riff/remote';

const pct = (xs: number[], p: number): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]!;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The surface's enabled float faders (the params a writes input can move). */
function faders(s: RemoteSurfaceMessage): string[] {
  const floats = new Set(s.params.filter((p) => p.type === 'float').map((p) => p.id));
  return s.pages
    .flatMap((p) => p.controls)
    .filter((c) => c.type === 'fader' && !c.disabled && floats.has(c.params[0]!))
    .map((c) => c.params[0]!);
}

test('F5-9a: iPhone remote over a fake USB link: surface, writes, values, press, timeline, close, link lost', async () => {
  test.setTimeout(300_000);
  const mux = await startFakeUsbmuxd();
  let sender: FakeSender | null = await startFakeSender({
    host: '127.0.0.1',
    port: 0,
    bonjour: false,
    fps: 10,
    rgbWidth: 64,
    rgbHeight: 48,
    depthWidth: 64,
    depthHeight: 48,
    link: 'usb',
  });
  mux.attach({
    deviceId: DEVICE,
    serialNumber: 'FAKE-E2E',
    portMap: { [CAPTURE_DEFAULT_PORT]: sender.port },
  });
  const { app, client, dir } = await launchApiApp({
    env: { RENDER_RIFF_E2E_USBMUXD_SOCKET: mux.socketPath },
  });
  const { editor, page: output, sketchRoot, consoleLog } = app.hook;
  const remoteGet = () => client.result<RemoteGetResult>('remote.get');
  const param = async (id: string): Promise<ApiParamInfo | undefined> =>
    (await client.result<ParamsListResult>('params.list', { bindable: true })).params.find(
      (p) => p.id === id,
    );
  try {
    const s = sender;
    // the plugin on (written to project.json), Stage 3 open, the Remote panel shown
    await client.result('modules.set', { name: REMOTE_MODULE, enabled: true });
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await output.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    await toLayout(editor, 'production');
    await activateTab(editor, 'Remote');
    const row = (key: string) => editor.getByTestId(`remote-${key}`);

    await test.step('connect over the fake USB link; the phone opens the remote -> surface', async () => {
      await output.evaluate(
        ([id, port]) => window.api!.capture.connect({ kind: 'usb', deviceId: id, port }),
        [DEVICE, CAPTURE_DEFAULT_PORT] as const,
      );
      await expect
        .poll(async () => (await remoteGet()).link, { timeout: 30_000 })
        .toEqual({ state: 'connected', kind: 'usb' });
      // nothing goes to the phone before it opens the remote
      expect(s.remote.surfaces).toHaveLength(0);
      s.remote.setOpen(true);
      await expect.poll(() => s.remote.surfaces.length, { timeout: 15_000 }).toBeGreaterThan(0);
      const surface = s.remote.surfaces.at(-1)!.message;
      // the default layout: one page "MIDI" built from the MIDI default slots
      expect(surface.pages.map((p) => p.name)).toEqual(['MIDI']);
      expect(surface.pages[0]!.controls.map((c) => c.params[0])).toContain(
        'vfx.pointcloud.throttle',
      );
      // F5-R1 (A4): the fixed Play / Stop / Restart triggers come with the default layout too
      expect(surface.params.map((p) => p.id)).toEqual(
        expect.arrayContaining(['play.toggle', 'play.stop', 'scene.restart']),
      );
      await expect.poll(async () => (await remoteGet()).open).toBe(true);
      // the panel names the rev the phone has last (a rebuild right after open, e.g. while the
      // stage-3 view settles, sends a newer surface: the phone always has the newest)
      await expect
        .poll(async () => (await row('connection').textContent()) === `open · rev ${s.remote.rev}`)
        .toBe(true);
      expect((await remoteGet()).rev).toBe(s.remote.rev);
    });

    const surface = s.remote.surfaces.at(-1)!.message;
    const id = faders(surface)[0]!;
    expect(id, 'an enabled float fader in the default layout').toBeTruthy();

    await test.step('a writes input sets the param; params.list / remote.get show it', async () => {
      const before = (await param(id))!;
      const n = (before.normalized ?? 0) < 0.5 ? 0.75 : 0.25;
      const sent = s.remote.input({ writes: [{ id, n }] });
      await expect
        .poll(async () => (await param(id))?.normalized ?? null, { timeout: 10_000 })
        .toBeCloseTo(n, 3);
      const r = await remoteGet();
      expect(r.lastInput).toMatchObject({ t: sent.t, what: id });
      expect(r.inputs).toBeGreaterThanOrEqual(1);
      // the phone gets the value back, acked with the input's seq
      const ack = await s.remote.waitAck(sent.seq);
      await expect(row('inputs')).not.toHaveText('0');
      await expect(row('last-input')).toContainText(id);
      expect(ack.message.rev).toBe(s.remote.rev);
    });

    await test.step('values come back at ~10 Hz while the value changes', async () => {
      const from = s.remote.values.length;
      const start = Date.now();
      for (let i = 0; Date.now() - start < 1500; i++) {
        s.remote.input({ writes: [{ id, n: 0.2 + 0.6 * ((i % 20) / 20) }] });
        await sleep(20);
      }
      await sleep(150);
      const got = s.remote.values
        .slice(from)
        .filter((v) => v.message.values.some((x) => x.id === id));
      const gaps = got.slice(1).map((v, i) => v.at - got[i]!.at);
      console.log(
        `[F5-9a] values while moving: ${got.length} in ~1.5 s, median gap ${Math.round(pct(gaps, 50))} ms`,
      );
      // 10 Hz: ~15 in 1.5 s; a loaded host stretches the timer, never sends more often
      expect(got.length).toBeGreaterThanOrEqual(5);
      expect(got.length).toBeLessThanOrEqual(20);
      expect(pct(gaps, 50)).toBeGreaterThanOrEqual(70);
      expect(pct(gaps, 50)).toBeLessThanOrEqual(250);
    });

    await test.step('latency over the fake link (logged for the plan)', async () => {
      const oneWay: number[] = [];
      const roundTrip: number[] = [];
      for (let i = 0; i < 20; i++) {
        const sent = s.remote.input({ writes: [{ id, n: i % 2 === 0 ? 0.3 : 0.6 }] });
        const ack = await s.remote.waitAck(sent.seq);
        roundTrip.push(ack.at - sent.sentAt);
        await expect.poll(async () => (await remoteGet()).lastInput?.t).toBe(sent.t);
        const last = (await remoteGet()).lastInput!;
        oneWay.push(last.at - sent.t); // same machine, skew 0: both are this clock
        await sleep(30);
      }
      const r = (xs: number[]) =>
        `p50 ${Math.round(pct(xs, 50))} / p95 ${Math.round(pct(xs, 95))} ms`;
      console.log(`[F5-9a] latency touch -> output ran it: ${r(oneWay)} (n=${oneWay.length})`);
      console.log(`[F5-9a] latency input -> values ack (incl. 100 ms tick): ${r(roundTrip)}`);
      expect(pct(oneWay, 50)).toBeLessThan(1000);
    });

    await test.step('remote.json with a button: a press fires the trigger once', async () => {
      const oldRev = s.remote.rev!;
      const info = (await param(id))!;
      const mid = ((info.min ?? 0) + (info.max ?? 1)) / 2;
      writeFileSync(
        join(sketchRoot, 'remote.json'),
        `${JSON.stringify({
          kind: 'render-riff.remote',
          version: 1,
          pages: [
            {
              name: 'E2E',
              controls: [
                { type: 'fader', param: id },
                { type: 'button', param: 'particles.reset' },
              ],
            },
          ],
          presets: [{ name: 'e2e', values: { [id]: mid } }],
        })}\n`,
      );
      await expect.poll(() => s.remote.rev, { timeout: 15_000 }).toBeGreaterThan(oldRev);
      const sf = s.remote.surfaces.at(-1)!.message;
      expect(sf.pages.map((p) => p.name)).toEqual(['E2E']);
      expect(sf.pages[0]!.controls.find((c) => c.type === 'button')).toMatchObject({
        params: ['particles.reset'],
      });
      expect(sf.pages[0]!.controls.every((c) => !c.disabled)).toBe(true);
      const resets = () => consoleLog.filter((l) => l.includes('particles.reset (remote)')).length;
      const before = resets();
      const sent = s.remote.input({ press: ['particles.reset'] });
      await s.remote.waitAck(sent.seq);
      await expect.poll(resets).toBe(before + 1);
      await sleep(500);
      expect(resets()).toBe(before + 1);
      expect((await remoteGet()).lastInput?.what).toContain('particles.reset');

      // F5-R1 (spec-1): the Mac recalls the preset (API; the Remote panel lists it)
      expect((await remoteGet()).presets).toEqual(['e2e']);
      await expect(editor.getByTestId('remote-preset-e2e')).toBeVisible();
      const recalled = await client.result<{ written: string[] }>('remote.preset', {
        name: 'e2e',
      });
      expect(recalled.written).toEqual([id]);
      expect((await param(id))!.value).toBeCloseTo(mid, 5);
    });

    await test.step('a timeline action: play, then stop', async () => {
      const applied = await client.result<SceneApplyResult>('scene.apply', {
        ops: [
          {
            op: 'add',
            entities: [
              testEntity({
                id: 'f59a-director',
                name: 'Director',
                components: [
                  {
                    id: 'dir',
                    type: 'timelineDirector',
                    data: { timeline: 'e2e-sample', playOnAwake: false, wrap: 'hold' },
                  },
                ],
              }),
            ],
          },
        ],
        label: 'F5-9a director',
      });
      await client.result('scene.get', { layer: 'live', afterSeq: applied.seq });
      await client.result('commands.run', { id: 'play.toggle' });
      const state = () => client.result<ApiTimelineState>('timeline.state');
      await expect
        .poll(
          async () => ((await state()).seq !== null ? (await state()).director?.timeline : null),
          {
            timeout: 30_000,
          },
        )
        .toBe('e2e-sample');
      expect((await state()).playing).toBe(false);
      // Play may rebuild the view (new rev): input against the current surface
      await sleep(500);
      const play = s.remote.input({ action: { op: 'timeline.play' } });
      await s.remote.waitAck(play.seq);
      await expect.poll(async () => (await state()).playing, { timeout: 10_000 }).toBe(true);
      await expect.poll(async () => (await state()).tick, { timeout: 10_000 }).toBeGreaterThan(0);
      const stop = s.remote.input({ action: { op: 'timeline.stop' } });
      await s.remote.waitAck(stop.seq);
      await expect.poll(async () => (await state()).playing, { timeout: 10_000 }).toBe(false);
      await expect.poll(async () => (await state()).tick).toBe(0);
      await client.result('commands.run', { id: 'play.toggle' });
    });

    await test.step('closing: the output sends nothing more', async () => {
      s.remote.setOpen(false);
      await expect.poll(async () => (await remoteGet()).open, { timeout: 10_000 }).toBe(false);
      await sleep(300); // a values message already on the wire
      const values = s.remote.values.length;
      const surfaces = s.remote.surfaces.length;
      // a change that an open remote would report, and an input the utility must drop (closed)
      await client.result('params.set', { id, normalized: 0.9 });
      s.remote.input({ writes: [{ id, n: 0.1 }] });
      await sleep(1000);
      expect(s.remote.values.length).toBe(values);
      expect(s.remote.surfaces.length).toBe(surfaces);
      expect((await param(id))?.normalized).toBeCloseTo(0.9, 3);
      await expect(row('connection')).toHaveText(/^closed/);
      await expect(editor.getByTestId('chip-remote')).toHaveCount(0);
    });

    await test.step('the link drops while open: Remote panel rows and the header chip', async () => {
      s.remote.setOpen(true);
      await expect.poll(async () => (await remoteGet()).open, { timeout: 15_000 }).toBe(true);
      await expect(row('connection')).toHaveText(/^open · rev \d+$/);
      // the cable is pulled: the phone goes away (the link retries and fails)
      await s.close();
      sender = null;
      await expect(editor.getByTestId('chip-remote')).toHaveText(/Remote: disconnected/, {
        timeout: 15_000,
      });
      await expect(row('connection')).toHaveText(/^closed/);
      expect((await remoteGet()).open).toBe(false);
      // the chip opens the Remote panel
      await activateTab(editor, 'Hierarchy');
      await editor.getByTestId('chip-remote').click();
      await expect(row('connection')).toBeVisible();
    });
  } finally {
    await output.evaluate(() => window.api!.capture.disconnect().catch(() => undefined));
    client.socket.destroy();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
    await sender?.close();
    await mux.close();
  }
});
