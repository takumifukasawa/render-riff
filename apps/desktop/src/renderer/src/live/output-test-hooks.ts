// OUTPUT window test hook (T411): the engine side of `window.__renderRiffTest` (see
// live/test-hooks.ts for the member list and the editor window's half). Only the output page
// imports this module (the editor must not reach the engine side: host/window-split.test.ts).
import { getEngineService } from '../host/output-boot';
import { setTimeSkipperDivisor } from '../host/time-skipper';
import { graphTestHook } from '../host/graph-test-hook';
import { getCaptureSource } from '../capture/shared-sources';
import type { CaptureLogEntry, RenderRiffTestHook } from './test-hooks';
import { samplesApplyMetrics } from './apply-metrics';
import { getStatsEngine, readParticlesEngine } from '../engine/engine';
import { probeRecords, registerTestModule } from '../scripts/test-probe';
import { createFrameTracer, startFrameTracer, stopFrameTracer } from './frame-trace';

const CAPTURE_LOG_MAX = 20_000;

/** Collect host tick timestamps for `ms` and return the intervals between them. */
function frameTimes(
  requestFrame: (cb: (t: number) => void) => number,
  ms: number,
): Promise<number[]> {
  return new Promise((resolve) => {
    const times: number[] = [];
    const t0 = performance.now();
    const tick = (t: number) => {
      times.push(t);
      if (performance.now() - t0 < ms) requestFrame(tick);
      else resolve(times);
    };
    requestFrame(tick);
  });
}

async function frameIntervals(
  requestFrame: (cb: (t: number) => void) => number,
  ms: number,
): Promise<number[]> {
  const times = await frameTimes(requestFrame, ms);
  return times.slice(1).map((x, i) => x - times[i]!);
}

/** OUTPUT window: the engine side. Returns the hook (null without the compiler API). */
export function installOutputTestHooks(): RenderRiffTestHook | null {
  const service = getEngineService();
  const ctl = service?.controller;
  if (!service || !ctl) return null;
  // SA03: the built-in test component (`testProbe`) exists in test builds only
  registerTestModule();
  const engine = service.engine;
  const tracer = createFrameTracer(engine.host);
  const log: CaptureLogEntry[] = [];
  const unsubs: Array<() => void> = [];
  for (const kind of ['live', 'recorded'] as const) {
    const src = getCaptureSource(kind);
    if (!src) continue;
    unsubs.push(
      src.onFrame((f) => {
        log.push({
          id: f.meta.frameId,
          source: f.source,
          sections: f.sections.map((x) => x.name),
          at: performance.now(),
        });
        if (log.length > CAPTURE_LOG_MAX) log.splice(0, log.length - CAPTURE_LOG_MAX);
      }),
    );
  }
  const hook: RenderRiffTestHook = {
    capture: { frames: () => log.slice() },
    apply: (text, opts) => ctl.apply(text, opts),
    diagnostics: () => ctl.diagnostics(),
    engineStats: () => getStatsEngine(engine),
    readParticles: async (n) => [...(await readParticlesEngine(engine, n))],
    metrics: () => samplesApplyMetrics(ctl.metrics),
    graph: graphTestHook(engine.host),
    userPass: {
      apply: async (id, text) => {
        const o = await service.userPasses?.apply(id, text);
        if (!o) throw new Error(`no user pass ${id} (compiler unavailable?)`);
        return {
          status: o.status,
          diagnostics: o.diagnostics ? [...o.diagnostics] : null,
          totalMs: o.sample.totalMs,
          phases: {
            compileRoundTrip: o.sample.compileReturnedAt! - o.sample.compileSentAt,
            convertMs: o.sample.convertMs,
            moduleMs: o.sample.moduleMs,
            compilationInfoMs: o.sample.compilationInfoMs,
            pipelineMs: o.sample.pipelineMs,
            engineMs: o.sample.engineReturnedAt! - o.sample.engineSentAt!,
            swapWaitMs: o.sample.firstFrameAt! - o.sample.engineReturnedAt!,
          },
        };
      },
    },
    lastGood: { restored: () => service.restored },
    timing: {
      intervals: (ms) => frameIntervals(engine.host.requestFrame, ms),
      ticks: async (ms) =>
        (await frameTimes(engine.host.requestFrame, ms)).map((t) => performance.timeOrigin + t),
      setDivisor: (n) => setTimeSkipperDivisor(engine.host.skipper, n),
      traceStart: () => startFrameTracer(tracer),
      traceStop: () => stopFrameTracer(tracer),
    },
    scene: {
      state: () => {
        const m = service.scene;
        return {
          name: m.name,
          scene: structuredClone(m.scene),
          runtime: structuredClone(m.runtime),
          seq: m.seq,
          source: m.source,
        };
      },
    },
    sceneTab: { stats: () => service.sceneTab() },
    gameTab: { stats: () => service.gameTab() },
    materials: { stats: () => service.materials() },
    sdfPairs: { stats: () => service.sdfPairs() },
    postPasses: { stats: () => service.postPasses() },
    play: { playing: () => service.playing() },
    scripts: {
      status: () => service.scripts(),
      probe: () => probeRecords(),
      patch: () => service.scriptPatch(),
      state: () => service.scriptsState(),
    },
    // editor-only members do not exist here (they belong to the editor window's hook)
    underlines: () => {
      throw new Error('underlines(): evaluate it in the editor window (T411)');
    },
  };
  window.__renderRiffTest = hook;
  void unsubs; // the output page lives as long as its hooks
  return hook;
}
