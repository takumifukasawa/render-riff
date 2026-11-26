import { useEffect, useRef, useState } from 'react';
import { CaptureControls } from './capture/CaptureControls';
import { DiagnosticsPanel } from './editor/DiagnosticsPanel';
import type { EditorDiagnostic } from './editor/diagnostics';
import { EditorView } from './editor/EditorView';
import { CaptureDebugPanel } from './capture/view/CaptureDebugView';
import { useDebugViewToggle } from './capture/view/shortcut';
import { OperatorPanel } from './layout/OperatorPanel';
import { EngineView } from './engine/EngineView';
import { getEngine } from './engine';
import { createApplyController, type ApplyController } from './live/apply-controller';
import { ApplyMetrics } from './live/apply-metrics';
import { MEASURE_COUNT, runMeasure } from './live/measure';
import type { ApplySample } from './live/apply-metrics';
import type {} from './live/test-hooks'; // Window.__renderRiffTest typing only (erased)
import { Stage } from './layout/Stage';
import { Stage3Layer, useStage3Toggle } from './stage3/Stage3View';
import { useLook } from './look/useLook';
import { LoadScreen, StatusBar } from './ui/StatusBar';
import { useSketchFile } from './ui/useSketchFile';

const SKETCH = 'default';
const SKETCH_PATH = `sketches/${SKETCH}/acceleration.glsl`;
// Build-time switches. The hook and self-test modules are only reachable through dynamic imports
// behind these constants, so a production build (flags unset) contains no `__renderRiffTest`.
const SELFTEST = import.meta.env.VITE_RENDER_RIFF_SELFTEST === '1';
const TEST_HOOKS = import.meta.env.VITE_RENDER_RIFF_TEST_HOOKS === '1' || SELFTEST;
const EMPTY: readonly EditorDiagnostic[] = [];

/** One controller per app (outside React state so StrictMode cannot duplicate it). */
let controller: ApplyController | null = null;
let onDiagnostics: (list: readonly EditorDiagnostic[]) => void = () => {};
function getController(): ApplyController | null {
  const api = window.api?.compiler;
  if (!api) return null;
  if (!controller) {
    const engine = getEngine();
    controller = createApplyController({
      compile: (req) => api.compile(req),
      applyCompute: (wgsl, revision) => engine.applyCompute(wgsl, revision),
      supersede: (revision) => engine.supersede('compute', revision),
      onDiagnostics: (list) => onDiagnostics(list),
      sketchPath: SKETCH,
      displayPath: SKETCH_PATH,
      metrics: new ApplyMetrics(
        256,
        import.meta.env['VITE_APPLY_METRICS'] === '1' ? (line) => console.info(line) : null,
      ),
    });
  }
  return controller;
}

export function App() {
  const look = useLook();
  const [debugOpen, toggleDebug] = useDebugViewToggle();
  const [stage3Open] = useStage3Toggle();
  const file = useSketchFile(SKETCH, window.api?.sketch);
  const doc = file.loaded?.text ?? null;
  const { adopt } = file;
  const [diagnostics, setDiagnostics] = useState<readonly EditorDiagnostic[]>(EMPTY);

  useEffect(() => {
    onDiagnostics = setDiagnostics;
    return () => {
      onDiagnostics = () => {};
    };
  }, []);

  const loaded = doc !== null;
  const docRef = useRef(doc);
  useEffect(() => {
    docRef.current = doc;
  });
  const selftestStarted = useRef(false);
  useEffect(() => {
    const ctl = getController();
    if (!TEST_HOOKS || !ctl || !loaded) return;
    let live = true;
    let uninstall = () => {};
    void import('./live/test-hooks').then(async ({ installTestHooks }) => {
      if (!live) return;
      uninstall = installTestHooks({
        apply: (text, opts) => {
          adopt(text);
          return ctl.apply(text, opts);
        },
        diagnostics: () => ctl.diagnostics(),
        engine: getEngine(),
        metrics: () => ctl.metrics.samples(),
      });
      const hook = window.__renderRiffTest;
      if (SELFTEST && hook && docRef.current !== null && !selftestStarted.current) {
        selftestStarted.current = true;
        const { runSelftest } = await import('./live/dev-selftest');
        void runSelftest(hook, docRef.current);
      }
    });
    return () => {
      live = false;
      uninstall();
    };
  }, [loaded, adopt]);

  const [samples, setSamples] = useState<readonly ApplySample[]>([]);
  useEffect(() => {
    const ctl = getController();
    if (!ctl) return;
    const sync = () => setSamples(ctl.metrics.samples());
    sync();
    return ctl.metrics.subscribe(sync);
  }, []);

  // `npm run measure` (VITE_RENDER_RIFF_MEASURE=N): scripted 1 + N applies, then print the result.
  const measureStarted = useRef(false);
  useEffect(() => {
    const ctl = getController();
    if (MEASURE_COUNT <= 0 || !ctl || !loaded || measureStarted.current) return;
    measureStarted.current = true;
    const engine = getEngine();
    void runMeasure(
      {
        apply: (text) => ctl.apply(text),
        frames: () => engine.getStats().frames,
        beginRun: (id) => ctl.metrics.beginRun(id),
        samples: (runId) => ctl.metrics.samples(runId),
        meta: () => ({
          ...window.api?.versions,
          particleCount: engine.getStats().particleCount,
        }),
      },
      MEASURE_COUNT,
    );
  }, [loaded]);

  if (doc === null)
    return (
      <LoadScreen message={file.loadError} apiMissing={file.apiMissing} onRetry={file.retry} />
    );
  return (
    <main className="flex h-screen flex-col bg-black">
      <div className="min-h-0 flex-1">
        <Stage
          mode={look.mode}
          visual={
            <>
              <EngineView />
              <Stage3Layer open={stage3Open} />
            </>
          }
          editor={
            <EditorView
              doc={doc}
              reloadKey={file.loaded?.seq}
              onChange={file.onEditorChange}
              diagnostics={diagnostics}
              onApply={(text) => void getController()?.apply(text)}
              onSave={file.save}
            />
          }
        />
      </div>
      <DiagnosticsPanel diagnostics={diagnostics} />
      <StatusBar
        apiMissing={file.apiMissing}
        conflict={file.conflict}
        notice={file.notice}
        onReload={file.reload}
        onKeepMine={file.keepMine}
      />
      <CaptureControls onOpenDebug={toggleDebug} />
      <OperatorPanel
        presetId={look.presetId}
        onPreset={look.choose}
        mode={look.mode}
        onToggleLayout={look.toggleLayout}
        samples={samples}
        debugOpen={debugOpen}
        onToggleDebug={toggleDebug}
      />
      <CaptureDebugPanel open={debugOpen} />
    </main>
  );
}
