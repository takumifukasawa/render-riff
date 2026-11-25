// Dev check (VITE_CAPTURE_LOG=1): connect to VITE_CAPTURE_TARGET (default auto) and log, once a
// second, what arrives through the frame MessagePort. Injected into index.html by the
// `capture-dev-log` plugin in electron.vite.config.ts only when the flag is set.
//
//   VITE_CAPTURE_LOG=1 VITE_CAPTURE_TARGET=127.0.0.1:47800 ELECTRON_ENABLE_LOGGING=1 npm run dev:bg
import type { CaptureStatus } from '../../../shared/capture';
import { createLiveCaptureSource, windowFramePorts } from './capture-source';
import { parseCaptureTarget } from './target';

function run(): void {
  const api = window.api?.capture;
  if (!api) {
    console.error('[capture] window.api.capture missing');
    return;
  }
  const target = parseCaptureTarget(import.meta.env.VITE_CAPTURE_TARGET as string | undefined);
  const source = createLiveCaptureSource(windowFramePorts(api));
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
  }, 1000);
  console.log(`[capture] dev log: connecting to ${JSON.stringify(target)}`);
  void api
    .connect(target)
    .catch((e: unknown) => console.error(`[capture] connect failed: ${String(e)}`));
}

run();
