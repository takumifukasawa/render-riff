// Dev check (VITE_CAPTURE_LOG=1): connect to VITE_CAPTURE_TARGET (default auto) and log, once a
// second, what arrives through the frame MessagePort. Injected into index.html by the
// `capture-dev-log` plugin in electron.vite.config.ts only when the flag is set.
//
//   VITE_CAPTURE_LOG=1 VITE_CAPTURE_TARGET=127.0.0.1:47800 ELECTRON_ENABLE_LOGGING=1 npm run dev:bg
//
// With VITE_CAPTURE_SCRIPT="wifi:30,usb:30" (target:seconds, ...; target syntax as VITE_CAPTURE_TARGET)
// it walks through the targets in order (S08 live check: one run covers both links) and logs `t=`
// (seconds since start) and `phase=` so screenshots (RENDER_RIFF_SHOT_*) can be matched to rows.
// With VITE_CAPTURE_RECORD_SECONDS=N it also records N seconds once frames flow, then plays the
// clip back in a loop and logs the `recorded` source (same port, same decode path) separately.
import type { CaptureStatus, CaptureTarget } from '../../../shared/capture';
import type { CaptureSource } from './capture-source';
import { getCaptureSource } from './shared-sources';
import { parseCaptureTarget } from './target';
import { roleFromSearch } from '../../../shared/app-windows';

function run(): void {
  const api = window.api?.capture;
  if (!api) {
    console.error('[capture] window.api.capture missing');
    return;
  }
  const target = parseCaptureTarget(import.meta.env.VITE_CAPTURE_TARGET as string | undefined);
  const source = getCaptureSource('live')!;
  const recorded = getCaptureSource('recorded')!;
  let frames = 0;
  let windowFrames = 0;
  let lastId: number | null = null;
  let outOfOrder = 0;
  let sectionsOk = true;
  let windowBytes = 0;
  let windowLat: number[] = [];
  source.onFrame((f) => {
    frames++;
    windowFrames++;
    for (const sec of f.sections) windowBytes += sec.data.byteLength;
    if (f.clockOffsetMs !== null) {
      windowLat.push(f.receivedAt - (f.meta.timestamps.sentAt - f.clockOffsetMs));
    }
    if (lastId !== null && f.meta.frameId <= lastId) outOfOrder++;
    lastId = f.meta.frameId;
    const names = f.sections.map((s) => s.name);
    sectionsOk &&= names.includes('rgb') && names.includes('depth');
  });
  const rec = trackRecorded(recorded);
  let status: CaptureStatus | null = null;
  api.onStatus((s) => (status = s));
  const fmt = (n: number | null | undefined, d = 1) => (n == null ? '-' : n.toFixed(d));
  const pct = (a: number[], q: number): number | null => {
    if (a.length === 0) return null;
    const b = [...a].sort((x, y) => x - y);
    return b[Math.min(b.length - 1, Math.floor(q * b.length))]!;
  };
  const script = parseScript(import.meta.env['VITE_CAPTURE_SCRIPT'] as string | undefined);
  const t0 = performance.now();
  let phase = 0;
  setInterval(() => {
    const s = status as CaptureStatus | null;
    const mbit = (windowBytes * 8) / 1e6;
    console.log(
      `[capture] t=${Math.round((performance.now() - t0) / 1000)} phase=${phase}` +
        ` mbit=${mbit.toFixed(1)} latP50=${fmt(pct(windowLat, 0.5))} latP95=${fmt(pct(windowLat, 0.95))}` +
        ` queue=${s?.stats.queueDepth ?? '-'} frames=${frames} fps=${windowFrames} lastId=${lastId ?? '-'} outOfOrder=${outOfOrder}` +
        ` sections=${sectionsOk ? 'ok' : 'missing'} state=${s?.state ?? '-'} link=${s?.link ?? '-'}` +
        ` endpoint=${s?.endpoint ?? '-'} offsetMs=${fmt(s?.stats.clockOffsetMs)}` +
        ` rttMs=${fmt(s?.stats.rttMs, 2)} latencyMs=${fmt(s?.stats.latencyMs)}` +
        ` dropped=${s?.stats.framesDropped ?? '-'} dup=${s?.stats.duplicatesDropped ?? '-'}` +
        ` reconnects=${s?.stats.reconnects ?? '-'} err=${s?.lastError ?? '-'}`,
    );
    windowFrames = 0;
    windowBytes = 0;
    windowLat = [];
    rec.log();
  }, 1000);
  const seconds = Number(import.meta.env.VITE_CAPTURE_RECORD_SECONDS ?? 0);
  if (seconds > 0) void recordThenLoop(api, () => frames, seconds);
  const go = (t: CaptureTarget) => {
    console.log(`[capture] dev log: connecting to ${JSON.stringify(t)} phase=${phase}`);
    void api
      .connect(t)
      .catch((e: unknown) => console.error(`[capture] connect failed: ${String(e)}`));
  };
  if (script.length === 0) {
    go(target);
  } else {
    const step = (i: number): void => {
      const st = script[i];
      if (!st) return;
      phase = i + 1;
      go(st.target);
      setTimeout(() => step(i + 1), st.seconds * 1000);
    };
    step(0);
  }
}

/** `wifi:30,usb:1:30` -> [{target wifi, 30 s}, {target usb:1, 30 s}] (the last `:N` is the duration). */
function parseScript(s: string | undefined): { target: CaptureTarget; seconds: number }[] {
  if (!s) return [];
  return s.split(',').map((part) => {
    const at = part.lastIndexOf(':');
    return { target: parseCaptureTarget(part.slice(0, at)), seconds: Number(part.slice(at + 1)) };
  });
}

/** Per-second summary of the recorded source: ids per pass repeat when the clip loops. */
function trackRecorded(source: CaptureSource) {
  let count = 0;
  let windowCount = 0;
  let lastId: number | null = null;
  let wraps = 0;
  const ids: number[] = [];
  source.onFrame((f) => {
    count++;
    windowCount++;
    if (lastId !== null && f.meta.frameId < lastId) wraps++;
    lastId = f.meta.frameId;
    if (ids.length < 400) ids.push(f.meta.frameId);
  });
  return {
    log() {
      if (count === 0) return;
      console.log(
        `[capture] recorded source: frames=${count} fps=${windowCount} lastId=${lastId ?? '-'}` +
          ` loopWraps=${wraps} source=${source.kind}`,
      );
      windowCount = 0;
    },
  };
}

async function recordThenLoop(
  api: NonNullable<Window['api']>['capture'],
  frames: () => number,
  seconds: number,
): Promise<void> {
  try {
    while (frames() < 5) await new Promise((r) => setTimeout(r, 200));
    console.log(`[capture] recording ${seconds} s`);
    await api.startRecording({ maxSeconds: seconds + 5 });
    await new Promise((r) => setTimeout(r, seconds * 1000));
    const st = await api.stopRecording();
    console.log(
      `[capture] recording done: file=${st.file} frames=${st.frames} bytes=${st.bytes} droppedToDisk=${st.droppedToDisk} err=${st.error ?? '-'}`,
    );
    const clips = await api.listRecordings();
    console.log(`[capture] clips: ${clips.map((c) => `${c.file}(${c.frames}fr)`).join(', ')}`);
    const clip = clips[0];
    if (!clip) return;
    const p = await api.play({ file: clip.file, loop: true });
    console.log(`[capture] playing ${clip.file} loop=${p.loop} count=${p.count}`);
  } catch (e) {
    console.error(`[capture] record/play failed: ${String(e)}`);
  }
}

// T411: frames arrive in the output window only.
if (roleFromSearch(location.search) === 'output') run();
