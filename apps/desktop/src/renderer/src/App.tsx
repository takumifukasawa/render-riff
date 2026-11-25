import { useEffect, useRef, useState } from 'react';
import { DiagnosticsPanel } from './editor/DiagnosticsPanel';
import type { EditorDiagnostic } from './editor/diagnostics';
import { EditorView } from './editor/EditorView';
import { OperatorPanel } from './layout/OperatorPanel';
import { EngineView } from './engine/EngineView';
import { getEngine } from './engine';
import { createApplyController, type ApplyController } from './live/apply-controller';
import { ApplyMetrics } from './live/apply-metrics';
import { runSelftest } from './live/dev-selftest';
import { MEASURE_COUNT, runMeasure } from './live/measure';
import type { ApplySample } from './live/apply-metrics';
import { installTestHooks, SELFTEST_ENABLED, TEST_HOOKS_ENABLED } from './live/test-hooks';
import { Stage } from './layout/Stage';
import { useLook } from './look/useLook';

const SKETCH = 'default';
const SKETCH_PATH = `sketches/${SKETCH}/acceleration.glsl`;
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
  const [doc, setDoc] = useState<string | null>(null);
  const [diagnostics, setDiagnostics] = useState<readonly EditorDiagnostic[]>(EMPTY);

  useEffect(() => {
    onDiagnostics = setDiagnostics;
    return () => {
      onDiagnostics = () => {};
    };
  }, []);

  const loaded = doc !== null;
  useEffect(() => {
    const ctl = getController();
    if (!TEST_HOOKS_ENABLED || !ctl || !loaded) return;
    const uninstall = installTestHooks({
      apply: (text, opts) => {
        setDoc(text);
        return ctl.apply(text, opts);
      },
      diagnostics: () => ctl.diagnostics(),
      engine: getEngine(),
      metrics: () => ctl.metrics.samples(),
    });
    console.info('[test-hooks] window.__renderRiffTest installed');
    return uninstall;
  }, [loaded]);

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
        samples: () => ctl.metrics.samples(),
        meta: () => ({
          ...window.api?.versions,
          particleCount: engine.getStats().particleCount,
        }),
      },
      MEASURE_COUNT,
    );
  }, [loaded]);

  const selftestStarted = useRef(false);
  useEffect(() => {
    const hook = window.__renderRiffTest;
    if (!SELFTEST_ENABLED || !hook || doc === null || selftestStarted.current) return;
    selftestStarted.current = true;
    void runSelftest(hook, doc);
  }, [doc]);

  useEffect(() => {
    const api = window.api?.sketch;
    if (!api) return;
    let live = true;
    void api.load(SKETCH).then((t) => live && setDoc(t));
    // External edits reload the text only; applying stays an explicit Cmd/Ctrl+Enter.
    const off = api.onExternalChange((c) => {
      if (c.name !== SKETCH) return;
      console.info('[sketch] external change reloaded', c.text.length);
      setDoc(c.text);
    });
    return () => {
      live = false;
      off();
    };
  }, []);

  if (doc === null) return <main className="h-screen bg-neutral-900" />;
  return (
    <main className="flex h-screen flex-col bg-black">
      <div className="min-h-0 flex-1">
        <Stage
          mode={look.mode}
          visual={<EngineView />}
          editor={
            <EditorView
              doc={doc}
              diagnostics={diagnostics}
              onApply={(text) => void getController()?.apply(text)}
              onSave={(text) => void window.api?.sketch.save(SKETCH, text)}
            />
          }
        />
      </div>
      <DiagnosticsPanel diagnostics={diagnostics} />
      <OperatorPanel
        presetId={look.presetId}
        onPreset={look.choose}
        mode={look.mode}
        onToggleLayout={look.toggleLayout}
        samples={samples}
      />
    </main>
  );
}
