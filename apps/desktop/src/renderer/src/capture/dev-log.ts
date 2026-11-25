// Dev check (VITE_CAPTURE_LOG=1): connect to VITE_CAPTURE_TARGET (default auto) and log, once a
// second, what arrives through the frame MessagePort. Injected into index.html by the
// `capture-dev-log` plugin in electron.vite.config.ts only when the flag is set.
//
//   VITE_CAPTURE_LOG=1 VITE_CAPTURE_TARGET=127.0.0.1:47800 ELECTRON_ENABLE_LOGGING=1 npm run dev:bg
//
// With VITE_CAPTURE_RECORD_SECONDS=N it also records N seconds once frames flow, then plays the
// clip back in a loop and logs the `recorded` source (same port, same decode path) separately.
import type { CaptureStatus } from '../../../shared/capture';
import {
  createCaptureSource,
  createPortHub,
  windowFramePorts,
  type CaptureSource,
} from './capture-source';
import { parseCaptureTarget } from './target';

function run(): void {
  const api = window.api?.capture;
  if (!api) {
    console.error('[capture] window.api.capture missing');
    return;
  }
  const target = parseCaptureTarget(import.meta.env.VITE_CAPTURE_TARGET as string | undefined);
  const hub = createPortHub(windowFramePorts(api));
  const source = createCaptureSource('live', hub);
  const recorded = createCaptureSource('recorded', hub);
  let frames = 0;
  let windowFrames = 0;
  let lastId: number | null = null;
  let outOfOrder = 0;
  let sectionsOk = true;
  source.onFrame((f) => {
    frames++;
    windowFrames++;
    if (lastId !== null && f.meta.frameId <= lastId) outOfOrder++;
    lastId = f.meta.frameId;
    const names = f.sections.map((s) => s.name);
    sectionsOk &&= names.includes('rgb') && names.includes('depth');
  });
  const rec = trackRecorded(recorded);
  let status: CaptureStatus | null = null;
  api.onStatus((s) => (status = s));
  const fmt = (n: number | null | undefined, d = 1) => (n == null ? '-' : n.toFixed(d));
  setInterval(() => {
    const s = status as CaptureStatus | null;
    console.log(
      `[capture] frames=${frames} fps=${windowFrames} lastId=${lastId ?? '-'} outOfOrder=${outOfOrder}` +
        ` sections=${sectionsOk ? 'ok' : 'missing'} state=${s?.state ?? '-'} link=${s?.link ?? '-'}` +
        ` endpoint=${s?.endpoint ?? '-'} offsetMs=${fmt(s?.stats.clockOffsetMs)}` +
        ` rttMs=${fmt(s?.stats.rttMs, 2)} latencyMs=${fmt(s?.stats.latencyMs)}` +
        ` dropped=${s?.stats.framesDropped ?? '-'} dup=${s?.stats.duplicatesDropped ?? '-'}` +
        ` reconnects=${s?.stats.reconnects ?? '-'} err=${s?.lastError ?? '-'}`,
    );
    windowFrames = 0;
    rec.log();
  }, 1000);
  const seconds = Number(import.meta.env.VITE_CAPTURE_RECORD_SECONDS ?? 0);
  if (seconds > 0) void recordThenLoop(api, () => frames, seconds);
  console.log(`[capture] dev log: connecting to ${JSON.stringify(target)}`);
  void api
    .connect(target)
    .catch((e: unknown) => console.error(`[capture] connect failed: ${String(e)}`));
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

run();
