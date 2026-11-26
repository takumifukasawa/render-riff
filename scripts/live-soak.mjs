// Live robustness soak against the real iPhone (S08). Runs the *same* capture service the Mac app
// uses (discovery + session + forwarder + real usbmuxd + Bonjour) headless, with a stub frame port
// that acks like a fast renderer, and measures per cycle: reconnect time, fps, latency p50/p95
// (per frame, from the frame's sentAt and the estimated clock offset), forwarder queue depth,
// drops, duplicates, bandwidth.
//
//   node scripts/live-soak.mjs --scenario cycles --n 5 --target auto [--out file.json]   # USB-only restart cycles
//   node scripts/live-soak.mjs --scenario steady --target usb:<id> --seconds 20
//   node scripts/live-soak.mjs --scenario cycles --target wifi --n 3    # Wi-Fi: see below
//   node scripts/live-soak.mjs --scenario steady --target wifi --seconds 20
//
// Link policy (S12, decision 0006): `auto` is USB only and never falls back to Wi-Fi, so there is no
// USB -> Wi-Fi switch scenario any more. `--target wifi` needs the phone's "Wi-Fi (insecure)" switch ON
// in the app (the default listener is loopback/USB only and does not advertise Bonjour); the script
// reminds you up front. The switch is persisted on the phone, so it survives the restarts in `cycles`.
//
// Needs: the phone app installed (bundle dev.renderriff.capture); `node scripts/usbmux-list.mjs`
// listing the phone for USB. The phone for the relaunch is RENDER_RIFF_DEVICE=<id|name>, or the single
// connected iPhone is picked automatically (scripts/resolve-device.mjs).
// Only ONE client may be connected to the phone at a time (a second one makes both flap): quit the
// Mac app first.
import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import console from 'node:console';
import process from 'node:process';
import { clearInterval, setImmediate, setInterval, setTimeout } from 'node:timers';
import { setTimeout as sleep } from 'node:timers/promises';
import { register } from 'tsx/esm/api';
import { resolveDevice } from './resolve-device.mjs';

register();
const cap = '../apps/desktop/src/utility/capture/';
const { createCaptureService } = await import(`${cap}service.ts`);
const { createBonjourBrowser } = await import(`${cap}discovery.ts`);
const { UsbmuxClient } = await import(`${cap}usbmux.ts`);
const { decodeFramePayload } = await import('@render-riff/frame-format');

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : dflt;
};
const scenario = arg('scenario', 'cycles');
const nCycles = Number(arg('n', '5'));
const targetArg = arg('target', 'auto');
const seconds = Number(arg('seconds', '20'));
const windowMs = Number(arg('window', '8')) * 1000;
const outFile = arg('out', null);
const DEVICE_ID = await resolveDevice().catch((e) => {
  console.error(`[soak] ${e.message}`);
  process.exit(1);
});
if (targetArg === 'wifi') {
  console.log(
    '[soak] --target wifi: turn ON the "Wi-Fi (insecure)" switch in the phone app first (decision 0006); phone and Mac on the same network.',
  );
}
const BUNDLE = 'dev.renderriff.capture';

const mux = new UsbmuxClient();

// --- measurement state ---
const events = []; // one per forwarded frame
const samples = []; // status every 100 ms
let lastStatus = null;
let ackCb = null;
const t0 = Date.now();
const rel = (t) => ((t - t0) / 1000).toFixed(2);

const port = {
  postMessage(m) {
    if (m.type !== 'frame') return;
    const f = decodeFramePayload(new Uint8Array(m.payload));
    const lat =
      m.clockOffsetMs === null ? null : m.receivedAt - (f.meta.timestamps.sentAt - m.clockOffsetMs);
    events.push({
      t: m.receivedAt,
      id: m.frameId,
      sid: f.meta.sessionId ?? null,
      lat,
      bytes: m.payload.byteLength,
      off: m.clockOffsetMs,
    });
    setImmediate(() => ackCb?.({ type: 'ack', frameId: m.frameId }));
  },
  onMessage(cb) {
    ackCb = cb;
  },
  close() {},
};

const svc = createCaptureService({
  usbmux: mux,
  bonjour: createBonjourBrowser(),
  recordingsDir: null,
  emitStatus: (s) => (lastStatus = s),
});
svc.attachPort(port);
const sampler = setInterval(() => {
  const s = svc.status();
  samples.push({
    t: Date.now(),
    state: s.state,
    link: s.link,
    q: s.stats.queueDepth,
    dropped: s.stats.framesDropped,
    dup: s.stats.duplicatesDropped,
    reconnects: s.stats.reconnects,
    off: s.stats.clockOffsetMs,
    deviceDropped: s.device?.framesDropped ?? null,
    fps: s.stats.fps,
  });
}, 100);

// --- helpers ---
const run = (cmd, args) =>
  new Promise((resolve, reject) =>
    execFile(cmd, args, (e, out, err) =>
      e ? reject(new Error(`${cmd}: ${err || e}`)) : resolve(out),
    ),
  );
const launchPhone = () =>
  run('xcrun', [
    'devicectl',
    'device',
    'process',
    'launch',
    '--device',
    DEVICE_ID,
    '--terminate-existing',
    BUNDLE,
  ]);
const waitFor = async (cond, ms, what) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = cond();
    if (v) return v;
    await sleep(20);
  }
  throw new Error(`timeout waiting for ${what}`);
};
const pct = (a, q) => {
  if (a.length === 0) return null;
  const b = [...a].sort((x, y) => x - y);
  return b[Math.min(b.length - 1, Math.floor(q * b.length))];
};
const r1 = (x) => (x === null || x === undefined ? null : Math.round(x * 10) / 10);

function summarize(from, to) {
  const ev = events.filter((e) => e.t >= from && e.t < to);
  const sm = samples.filter((s) => s.t >= from && s.t < to);
  const lat = ev.map((e) => e.lat).filter((x) => x !== null);
  const bytes = ev.reduce((a, e) => a + e.bytes, 0);
  const spanS = (to - from) / 1000;
  // non-increasing ids within one sessionId (= duplicate / reordered frames that reached the renderer)
  let nonIncreasing = 0;
  for (let i = 1; i < ev.length; i++) {
    if (ev[i].sid === ev[i - 1].sid && ev[i].id <= ev[i - 1].id) nonIncreasing++;
  }
  const gaps = ev.reduce(
    (a, e, i) => a + (i > 0 && e.sid === ev[i - 1].sid ? e.id - ev[i - 1].id - 1 : 0),
    0,
  );
  const first = sm[0];
  const last = sm[sm.length - 1];
  return {
    frames: ev.length,
    fps: r1(ev.length / spanS),
    mbit: r1((bytes * 8) / 1e6 / spanS),
    kbPerFrame: r1(bytes / Math.max(1, ev.length) / 1024),
    latP50: r1(pct(lat, 0.5)),
    latP95: r1(pct(lat, 0.95)),
    latMax: r1(lat.length ? Math.max(...lat) : null),
    queueMax: sm.length ? Math.max(...sm.map((s) => s.q)) : null,
    queueMean: sm.length ? r1(sm.reduce((a, s) => a + s.q, 0) / sm.length) : null,
    fwdDropped: first && last ? last.dropped - first.dropped : null,
    dupDropped: first && last ? last.dup - first.dup : null,
    idGaps: gaps,
    nonIncreasing,
    links: [...new Set(sm.map((s) => s.link).filter(Boolean))].join('+'),
  };
}

async function connect(target) {
  const reply = await svc.handle({ id: 1, type: 'connect', target });
  if (!reply.ok) throw new Error(reply.error);
}
const parseTarget = (s) =>
  s === 'wifi'
    ? { kind: 'wifi' }
    : s.startsWith('usb:')
      ? { kind: 'usb', deviceId: Number(s.slice(4)) }
      : { kind: 'auto' };

const results = { scenario, startedAt: new Date(t0).toISOString(), rows: [] };
const log = (...a) => console.log(`[soak ${rel(Date.now())}s]`, ...a);

// --- scenarios ---
async function cycles() {
  log(`connect ${targetArg}, then ${nCycles} phone restarts`);
  await connect(parseTarget(targetArg));
  await waitFor(() => events.length > 5, 20000, 'first frames');
  await sleep(3000);
  for (let i = 1; i <= nCycles; i++) {
    const prev = events.at(-1);
    const prevSid = prev.sid;
    const preOff = svc.status().stats.clockOffsetMs;
    const reconBefore = svc.status().stats.reconnects;
    const tCmd = Date.now();
    await launchPhone();
    const tCmdEnd = Date.now();
    const firstNew = await waitFor(
      () => events.find((e) => e.t >= tCmd && e.sid !== prevSid),
      40000,
      `frames of a new session (cycle ${i})`,
    );
    const lostSample = samples.find((s) => s.t >= tCmd && s.state !== 'connected');
    const reSample = samples.find((s) => s.t >= tCmd && s.reconnects > reconBefore);
    // The first status after the new link is adopted: does it still carry the previous offset?
    const offAtAdopt = reSample ? reSample.off : null;
    await sleep(windowMs);
    const tw0 = firstNew.t;
    const sum = summarize(tw0, tw0 + windowMs);
    const row = {
      cycle: i,
      reconnectFromCmdMs: firstNew.t - tCmd,
      reconnectFromLaunchReturnMs: firstNew.t - tCmdEnd,
      lostAfterMs: lostSample ? lostSample.t - tCmd : null,
      offsetBefore: r1(preOff),
      offsetAtAdopt: r1(offAtAdopt),
      offsetFirstFrame: r1(firstNew.off),
      offsetEnd: r1(svc.status().stats.clockOffsetMs),
      ...sum,
    };
    results.rows.push(row);
    log(JSON.stringify(row));
    await sleep(1500);
  }
}

async function steady() {
  await connect(parseTarget(targetArg));
  await waitFor(() => events.length > 5, 20000, 'first frames');
  await sleep(2000);
  const a = Date.now();
  await sleep(seconds * 1000);
  const row = { target: targetArg, ...summarize(a, Date.now()) };
  results.rows.push(row);
  log(JSON.stringify(row));
}

try {
  if (scenario === 'cycles') await cycles();
  else if (scenario === 'steady') await steady();
  else throw new Error(`unknown scenario ${scenario}`);
  results.final = { status: svc.status() };
  console.log(JSON.stringify(results.rows, null, 1));
} catch (e) {
  console.error('[soak] failed:', e.message);
  process.exitCode = 1;
} finally {
  clearInterval(sampler);
  await svc.handle({ id: 2, type: 'disconnect' });
  svc.dispose();
  if (outFile) writeFileSync(outFile, JSON.stringify({ ...results, final: undefined }, null, 1));
  void lastStatus;
  setTimeout(() => process.exit(), 200);
}
