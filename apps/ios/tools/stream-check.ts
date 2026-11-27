// On-device check of the iPhone sender without the Mac receiver app (S05).
// Connects to the phone over Wi-Fi (Bonjour `_renderriff._tcp` via dns-sd, or --host), sends
// start + pings, receives frames for --seconds, validates them with @render-riff/frame-format, and
// writes one RGB JPEG + depth/mask PNG previews to a temp dir for a visual check.
//
//   cd apps/ios && npm run stream:check -- [--host <ip>] [--port 47800] [--seconds 10] [--min-frames 250]
//
// Exit code 0 = all checks passed.
import { spawn } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import {
  createMessageReader,
  pushMessageReader,
  decodeMessage,
  encodeControlMessage,
  estimateClockOffset,
  findSection,
  sectionAsFloat32,
  type ClockSample,
  type DecodedFrame,
  type StreamStatus,
} from '@render-riff/frame-format';

const DEVICE_PORT = 47800; // StreamPort.tcp in apps/ios/CaptureCore (docs/architecture.md)
const SERVICE = '_renderriff._tcp';

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

/** Runs `dns-sd` (never exits on its own) and returns the first line matching `re`. */
function dnsSd(args: string[], re: RegExp, timeoutMs: number): Promise<RegExpMatchArray | null> {
  return new Promise((resolve) => {
    const p = spawn('dns-sd', args);
    let buf = '';
    const done = (m: RegExpMatchArray | null) => {
      clearTimeout(t);
      p.kill();
      resolve(m);
    };
    const t = setTimeout(() => done(null), timeoutMs);
    p.stdout.on('data', (d: Buffer) => {
      buf += d.toString();
      for (const line of buf.split('\n')) {
        const m = line.match(re);
        if (m) return done(m);
      }
    });
  });
}

async function discover(): Promise<{ host: string; port: number }> {
  // "Timestamp  A/R  Flags  if  Domain  Service Type  Instance Name"
  const b = await dnsSd(
    ['-B', SERVICE, 'local'],
    /\sAdd\s+\d+\s+\d+\s+local\.\s+_renderriff\._tcp\.\s+(.+)$/,
    5000,
  );
  if (!b)
    throw new Error(
      `no ${SERVICE} service found (is the app in the foreground on the same network?)`,
    );
  const name = b[1]!.trim();
  const l = await dnsSd(['-L', name, SERVICE, 'local'], /can be reached at (\S+?)\.?:(\d+)/, 5000);
  if (!l) throw new Error(`could not resolve service "${name}"`);
  const { address } = await lookup(l[1]!, { family: 4 });
  console.log(`bonjour: "${name}" -> ${l[1]} (${address}):${l[2]}`);
  return { host: address, port: Number(l[2]) };
}

function png(width: number, height: number, gray: Uint8Array): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // grayscale
  const raw = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++)
    raw.set(gray.subarray(y * width, (y + 1) * width), y * (width + 1) + 1);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** frame-format decoders drop unknown metadata keys; read sessionId from the raw JSON. */
function rawMetaSessionId(payload: Uint8Array): string | undefined {
  const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const headerLength = dv.getUint16(6, true);
  const metaLength = dv.getUint32(8, true);
  const json = new TextDecoder().decode(payload.subarray(headerLength, headerLength + metaLength));
  const v = (JSON.parse(json) as { sessionId?: unknown }).sessionId;
  return typeof v === 'string' ? v : undefined;
}

interface Expect {
  name: string;
  format: string;
  width: number;
  height: number;
  length?: number;
}

const EXPECTED: Expect[] = [
  { name: 'rgb', format: 'jpeg', width: 960, height: 720 },
  { name: 'depth', format: 'f32', width: 256, height: 192, length: 256 * 192 * 4 },
  { name: 'confidence', format: 'u8', width: 256, height: 192, length: 256 * 192 },
  { name: 'personMask', format: 'u8', width: 256, height: 192, length: 256 * 192 },
];

function checkFrame(f: DecodedFrame): string[] {
  const problems: string[] = [];
  for (const e of EXPECTED) {
    const s = findSection(f, e.name);
    if (!s) problems.push(`missing ${e.name}`);
    else if (s.format !== e.format || s.width !== e.width || s.height !== e.height)
      problems.push(`${e.name} is ${s.format} ${s.width}x${s.height}`);
    else if (e.length !== undefined && s.data.length !== e.length)
      problems.push(`${e.name} length ${s.data.length}`);
  }
  const rgb = findSection(f, 'rgb');
  if (rgb && !(rgb.data[0] === 0xff && rgb.data[1] === 0xd8)) problems.push('rgb is not a JPEG');
  if (f.meta.cameraToWorld.length !== 16) problems.push('cameraToWorld');
  if (f.meta.intrinsics.referenceWidth !== 1920 || f.meta.intrinsics.referenceHeight !== 1440)
    problems.push(
      `intrinsics reference ${f.meta.intrinsics.referenceWidth}x${f.meta.intrinsics.referenceHeight}`,
    );
  return problems;
}

async function main() {
  const seconds = Number(arg('seconds', '10'));
  const minFrames = Number(arg('min-frames', '250'));
  const hostArg = arg('host');
  const target = hostArg
    ? { host: hostArg, port: Number(arg('port', String(DEVICE_PORT))) }
    : await discover();
  const outDir = mkdtempSync(join(tmpdir(), 'rr-stream-check-'));

  const sock: Socket = connect({ host: target.host, port: target.port, noDelay: true });
  await new Promise<void>((res, rej) => {
    sock.once('connect', res);
    sock.once('error', rej);
  });
  console.log(`connected to ${target.host}:${target.port}`);
  const send = (m: Parameters<typeof encodeControlMessage>[0]) =>
    sock.write(encodeControlMessage(m));

  const reader = createMessageReader();
  const pongs: ClockSample[] = [];
  const arrivals: number[] = [];
  const sentAts: number[] = [];
  const ids: number[] = [];
  const sessionIds = new Set<string>();
  const problems = new Map<string, number>();
  const statuses: StreamStatus[] = [];
  let firstFrameAt: number | null = null;
  let bytes = 0;
  let previewWritten = false;
  let finish: () => void = () => undefined;
  const finished = new Promise<void>((r) => (finish = r));

  sock.on('data', (chunk: Buffer) => {
    const now = Date.now();
    for (const raw of pushMessageReader(
      reader,
      new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength),
    )) {
      const m = decodeMessage(raw);
      if (m.kind === 'pong')
        pongs.push({
          t0: m.t0,
          t1: m.t1,
          t2: m.t2,
          t3: performance.timeOrigin + performance.now(),
        });
      else if (m.kind === 'status') statuses.push(m.status);
      else if (m.kind === 'error') console.log(`device error: ${m.code} ${m.message}`);
      else if (m.kind === 'frame') {
        if (firstFrameAt === null) {
          firstFrameAt = now;
          setTimeout(finish, seconds * 1000);
        }
        if (now - firstFrameAt > seconds * 1000) continue;
        const f = m.frame;
        arrivals.push(now);
        sentAts.push(f.meta.timestamps.sentAt);
        ids.push(f.meta.frameId);
        bytes += raw.payload.length + 8;
        const sid = rawMetaSessionId(raw.payload);
        if (sid) sessionIds.add(sid);
        else problems.set('missing sessionId', (problems.get('missing sessionId') ?? 0) + 1);
        for (const p of checkFrame(f)) problems.set(p, (problems.get(p) ?? 0) + 1);
        if (!previewWritten && now - firstFrameAt > 2000) {
          previewWritten = true;
          writePreviews(f, outDir);
        }
      }
    }
  });
  sock.on('close', () => finish());
  sock.on('error', (e) => console.log(`socket error: ${String(e)}`));

  send({ kind: 'start' });
  const pinger = setInterval(
    () => send({ kind: 'ping', t0: performance.timeOrigin + performance.now() }),
    250,
  );
  const giveUp = setTimeout(finish, (seconds + 15) * 1000);
  await finished;
  clearInterval(pinger);
  clearTimeout(giveUp);
  send({ kind: 'stop' });
  await new Promise((r) => setTimeout(r, 300));
  sock.destroy();

  // --- report ---
  const n = ids.length;
  const span = n > 1 ? (arrivals[n - 1]! - arrivals[0]!) / 1000 : 0;
  const fps = span > 0 ? (n - 1) / span : 0;
  let monotonic = true;
  let gaps = 0;
  for (let i = 1; i < n; i++) {
    if (ids[i]! <= ids[i - 1]!) monotonic = false;
    gaps += ids[i]! - ids[i - 1]! - 1;
  }
  const clock = estimateClockOffset(pongs);
  const latencies = clock
    ? sentAts.map((s, i) => arrivals[i]! - (s - clock.offset)).sort((a, b) => a - b)
    : [];
  const pct = (p: number) =>
    latencies[Math.min(latencies.length - 1, Math.floor(p * latencies.length))];
  const lastStatus = statuses.at(-1);

  console.log(
    `frames: ${n} in ${seconds} s window (arrival span ${span.toFixed(2)} s), ${fps.toFixed(2)} fps`,
  );
  console.log(`frameId: ${ids[0]}..${ids[n - 1]}, monotonic ${monotonic}, id gaps ${gaps}`);
  console.log(
    `bandwidth: ${((bytes * 8) / 1e6 / seconds).toFixed(1)} Mbit/s, ${(bytes / Math.max(n, 1) / 1024).toFixed(0)} KiB/frame`,
  );
  console.log(`sessionIds: ${[...sessionIds].join(', ') || '(none)'}`);
  console.log(
    clock
      ? `clock: offset(device-mac) ${clock.offset.toFixed(1)} ms, best rtt ${clock.rtt.toFixed(1)} ms, ${clock.samples} pongs`
      : `clock: no usable pong (${pongs.length} received)`,
  );
  if (latencies.length)
    console.log(
      `latency sentAt->arrival (ms): p50 ${pct(0.5)!.toFixed(1)} p95 ${pct(0.95)!.toFixed(1)} max ${latencies.at(-1)!.toFixed(1)}`,
    );
  console.log(`status messages: ${statuses.length}, last ${JSON.stringify(lastStatus)}`);
  console.log(`problems: ${problems.size ? JSON.stringify(Object.fromEntries(problems)) : 'none'}`);
  console.log(`previews: ${previewWritten ? outDir : '(none written)'}`);

  const failures: string[] = [];
  if (n < minFrames) failures.push(`${n} frames < ${minFrames}`);
  if (!monotonic) failures.push('frame ids not monotonic');
  if (problems.size) failures.push('invalid frames');
  if (!clock) failures.push('no clock estimate');
  if (sessionIds.size !== 1) failures.push(`${sessionIds.size} session ids`);
  if (fps < 27 || fps > 33) failures.push(`fps ${fps.toFixed(2)} not ~30`);
  console.log(failures.length ? `FAIL: ${failures.join('; ')}` : 'PASS');
  process.exit(failures.length ? 1 : 0);
}

function writePreviews(f: DecodedFrame, dir: string) {
  const rgb = findSection(f, 'rgb');
  if (rgb) writeFileSync(join(dir, `frame-${f.meta.frameId}-rgb.jpg`), rgb.data);
  const depth = findSection(f, 'depth');
  if (depth) {
    const d = sectionAsFloat32(depth);
    const g = new Uint8Array(d.length);
    // near = bright, 0..5 m; no depth = black
    for (let i = 0; i < d.length; i++) {
      const v = d[i]!;
      g[i] =
        v > 0 && Number.isFinite(v) ? Math.max(1, Math.round(255 * (1 - Math.min(v, 5) / 5))) : 0;
    }
    writeFileSync(
      join(dir, `frame-${f.meta.frameId}-depth.png`),
      png(depth.width, depth.height, g),
    );
  }
  for (const name of ['personMask', 'confidence']) {
    const s = findSection(f, name);
    if (!s) continue;
    const g = name === 'confidence' ? s.data.map((v) => v * 127) : s.data;
    writeFileSync(join(dir, `frame-${f.meta.frameId}-${name}.png`), png(s.width, s.height, g));
  }
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
