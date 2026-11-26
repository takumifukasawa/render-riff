// Live robustness soak against the real iPhone (S08). Runs the *same* capture service the Mac app
// uses (discovery + session + forwarder + real usbmuxd + Bonjour) headless, with a stub frame port
// that acks like a fast renderer, and measures per cycle: reconnect time, fps, latency p50/p95
// (per frame, from the frame's sentAt and the estimated clock offset), forwarder queue depth,
// drops, duplicates, bandwidth.
//
//   node scripts/live-soak.mjs --scenario cycles --n 5 --target auto [--out file.json]
//   node scripts/live-soak.mjs --scenario switch               # auto: USB -> (simulated USB loss) -> Wi-Fi -> USB (S12: obsolete, auto no longer falls back to Wi-Fi)
//   node scripts/live-soak.mjs --scenario steady --target wifi --seconds 20
//
// Needs: the phone app installed (bundle dev.renderriff.capture), the device id in DEVICE_ID
// (default: the S08 test phone), `node scripts/usbmux-list.mjs` listing it for USB.
// Only ONE client may be connected to the phone at a time (a second one makes both flap): quit the
// Mac app first.
import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import console from 'node:console';
import process from 'node:process';
import { clearInterval, setImmediate, setInterval, setTimeout } from 'node:timers';
import { setTimeout as sleep } from 'node:timers/promises';
import { register } from 'tsx/esm/api';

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
const DEVICE_ID = process.env.DEVICE_ID ?? '<device-id>';
const BUNDLE = 'dev.renderriff.capture';

// --- USB wrapper that can simulate losing the cable (the phone cannot be unplugged by a script) ---
const real = new UsbmuxClient();
let usbHandlers = null;
let usbDevice = null;
let usbBlocked = false;
let usbSock = null;
const mux = {
  connect: async (id, port) => {
    if (usbBlocked) throw new Error('usb unplugged (simulated)');
    usbSock = await real.connect(id, port);
    return usbSock;
  },
  listen: async (h) => {
    usbHandlers = h;
    return real.listen({
      onAttach: (d) => {
        usbDevice = d;
        if (!usbBlocked) h.onAttach(d);
      },
      onDetach: (id) => h.onDetach(id),
      onClose: (e) => h.onClose?.(e),
    });
  },
};
const unplugUsb = () => {
  usbBlocked = true;
  usbSock?.destroy(); // the socket dies like a pulled cable ...
  if (usbDevice) usbHandlers?.onDetach(usbDevice.deviceId); // ... and usbmuxd reports Detached
};
const replugUsb = () => {
  usbBlocked = false;
  if (usbDevice) usbHandlers?.onAttach(usbDevice); // usbmuxd reports Attached
};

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

async function switching() {
  await connect({ kind: 'auto' });
  const e0 = await waitFor(() => events[0], 20000, 'first frame');
  await sleep(4000);
  const link0 = svc.status().link;
  log(`auto connected, link=${link0}`);
  results.rows.push({
    phase: 'usb steady',
    ...summarize(Date.now() - 3000, Date.now()),
    link: link0,
  });

  // USB loss -> Wi-Fi
  const tUnplug = Date.now();
  const preCount = events.length;
  unplugUsb();
  const firstWifi = await waitFor(
    () => samples.find((s) => s.t >= tUnplug && s.link === 'wifi' && s.state === 'connected'),
    30000,
    'wifi fallback',
  );
  const firstWifiFrame = await waitFor(
    () => events.find((e, i) => i >= preCount && e.t >= firstWifi.t),
    30000,
    'frame on wifi',
  );
  const gapEvents = events.filter((e) => e.t >= tUnplug);
  const lastUsbFrame = events.slice(0, preCount).at(-1);
  results.rows.push({
    phase: 'usb->wifi',
    linkLostToConnectedMs: firstWifi.t - tUnplug,
    lastUsbFrameToFirstWifiFrameMs: firstWifiFrame.t - lastUsbFrame.t,
    lastUsbId: lastUsbFrame.id,
    firstWifiId: firstWifiFrame.id,
  });
  log(JSON.stringify(results.rows.at(-1)));
  await sleep(6000);
  results.rows.push({
    phase: 'wifi steady',
    ...summarize(Date.now() - 5000, Date.now()),
    link: svc.status().link,
  });

  // USB back -> upgrade
  const tReplug = Date.now();
  const preCount2 = events.length;
  const dup0 = svc.status().stats.duplicatesDropped;
  replugUsb();
  const usbBack = await waitFor(
    () => samples.find((s) => s.t >= tReplug && s.link === 'usb' && s.state === 'connected'),
    30000,
    'usb upgrade',
  );
  const lastWifiFrame = events.slice(0, preCount2).at(-1);
  const firstUsbFrame = await waitFor(
    () => events.find((e, i) => i >= preCount2 && e.t >= usbBack.t),
    30000,
    'frame on usb',
  );
  await sleep(5000);
  const after = events.slice(preCount2);
  let nonInc = 0;
  for (let i = 1; i < after.length; i++) if (after[i].id <= after[i - 1].id) nonInc++;
  results.rows.push({
    phase: 'wifi->usb',
    replugToUsbConnectedMs: usbBack.t - tReplug,
    lastWifiFrameToFirstUsbFrameMs: firstUsbFrame.t - lastWifiFrame.t,
    lastWifiId: lastWifiFrame.id,
    firstUsbId: firstUsbFrame.id,
    nonIncreasingAfter: nonInc,
    duplicatesDroppedDuringSwitch: svc.status().stats.duplicatesDropped - dup0,
  });
  log(JSON.stringify(results.rows.at(-1)));
  results.rows.push({
    phase: 'usb steady 2',
    ...summarize(Date.now() - 4000, Date.now()),
    link: svc.status().link,
  });
  void e0;
  void gapEvents;
}

try {
  if (scenario === 'cycles') await cycles();
  else if (scenario === 'steady') await steady();
  else if (scenario === 'switch') await switching();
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
