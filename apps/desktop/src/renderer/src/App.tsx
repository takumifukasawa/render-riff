import { useCallback, useEffect, useRef, useState } from 'react';
import { STAGE3_TOGGLE_LABEL } from '../../shared/stage3-toggle';
import { CaptureControls } from './capture/CaptureControls';
import { DiagnosticsPanel } from './editor/DiagnosticsPanel';
import type { EditorDiagnostic } from './editor/diagnostics';
import { EditorView } from './editor/EditorView';
import {
  FREE_PARTICLES_FUNCTION_ID,
  getFunctionRegistry,
  getFunctionSessions,
} from './editor/functions/app-functions';
import { type EditableFunction } from './editor/functions/registry';
import { functionCycleStep } from './editor/functions/shortcut';
import defaultAccelerationGlsl from './fixtures/acceleration-default.glsl?raw';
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
import { useSketchFile, type Notice } from './ui/useSketchFile';

const SKETCH = 'default';
const SKETCH_PATH = `sketches/${SKETCH}/acceleration.glsl`;
const NOTICE_MS = 3000;
// Build-time switches. The hook and self-test modules are only reachable through dynamic imports
// behind these constants, so a production build (flags unset) contains no `__renderRiffTest`.
const SELFTEST = import.meta.env.VITE_RENDER_RIFF_SELFTEST === '1';
const TEST_HOOKS = import.meta.env.VITE_RENDER_RIFF_TEST_HOOKS === '1' || SELFTEST;

/** One controller per app (outside React state so StrictMode cannot duplicate it). */
let controller: ApplyController | null = null;
/** The stage-1 function's diagnostics go to its session (shown while it is the active function). */
const onDiagnostics = (list: readonly EditorDiagnostic[]) =>
  getFunctionSessions().setDiagnostics(FREE_PARTICLES_FUNCTION_ID, list);
function getController(): ApplyController | null {
  const api = window.api?.compiler;
  if (!api) return null;
  if (!controller) {
    const engine = getEngine();
    controller = createApplyController({
      compile: (req) => api.compile(req),
      applyCompute: (wgsl, revision) => engine.applyCompute(wgsl, revision),
      supersede: (revision) => engine.supersede('compute', revision),
      onDiagnostics,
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

/** The editable functions (stage-1 acceleration + every VFX lane's update); see app-functions.ts. */
function appRegistry() {
  return getFunctionRegistry({
    apply: (text) => getController()?.apply(text),
    defaultText: () => defaultAccelerationGlsl,
  });
}

export function App() {
  const look = useLook();
  const [debugOpen, toggleDebug] = useDebugViewToggle();
  const [stage3Open] = useStage3Toggle();
  const registry = appRegistry();
  const sessions = getFunctionSessions();
  const [functions, setFunctions] = useState<readonly EditableFunction[]>(() => registry.list());
  const [activeId, setActiveId] = useState(sessions.active);
  const [diagnostics, setDiagnostics] = useState<readonly EditorDiagnostic[]>(() =>
    sessions.diagnostics(sessions.active),
  );
  const [dirtyIds, setDirtyIds] = useState<readonly string[]>([]);
  const [fnNotice, setFnNotice] = useState<Notice | null>(null);
  useEffect(() => registry.subscribe(() => setFunctions(registry.list())), [registry]);
  useEffect(() => {
    const sync = () => {
      setActiveId(sessions.active);
      setDiagnostics(sessions.diagnostics(sessions.active));
      setDirtyIds(sessions.dirtyIds());
    };
    sync();
    return sessions.subscribe(sync);
  }, [sessions]);
  const active = functions.find((f) => f.id === activeId) ?? functions[0]!;
  const file = useSketchFile(active.sketch, window.api?.sketch, {
    file: active.file,
    ...(active.id === FREE_PARTICLES_FUNCTION_ID ? {} : { fallback: active.defaultText() }),
    sessions,
    fnId: active.id,
  });
  const doc = file.loaded?.text ?? null;
  const { adopt } = file;

  const selectFunction = useCallback(
    (id: string) => {
      if (registry.get(id)) sessions.select(id);
    },
    [registry, sessions],
  );
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const step = functionCycleStep(e);
      if (step === 0) return;
      e.preventDefault();
      const next = registry.cycle(sessions.active, step);
      if (next) sessions.select(next.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [registry, sessions]);

  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(noticeTimer.current), []);
  const applyActive = useCallback(
    async (fn: EditableFunction, text: string) => {
      const r = await fn.apply(text);
      if (r.status === 'queued') {
        clearTimeout(noticeTimer.current);
        setFnNotice({
          kind: 'info',
          text: `${fn.label}: not running, applied when it starts (open the stage-3 view: ${STAGE3_TOGGLE_LABEL})`,
        });
        noticeTimer.current = setTimeout(() => setFnNotice(null), NOTICE_MS * 2);
      } else if (r.diagnostics) {
        sessions.setDiagnostics(fn.id, r.diagnostics);
      }
    },
    [sessions],
  );

  const loaded = doc !== null;
  const docRef = useRef(doc);
  useEffect(() => {
    docRef.current = doc;
  });
  // The hook must not be re-installed when the shown function (and so `adopt`) changes: tests
  // would see `window.__renderRiffTest` vanish while the async re-install is in flight.
  const adoptRef = useRef(adopt);
  useEffect(() => {
    adoptRef.current = adopt;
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
        // Stage-1 hook: always the free-particles function; its text is put in the editor only
        // while that function is the one shown.
        apply: (text, opts) => {
          if (sessions.active === FREE_PARTICLES_FUNCTION_ID) adoptRef.current(text);
          return ctl.apply(text, opts);
        },
        diagnostics: () => ctl.diagnostics(),
        engine: getEngine(),
        metrics: () => ctl.metrics.samples(),
        functions: {
          list: () =>
            registry
              .list()
              .map((f) => ({ id: f.id, label: f.label, sketch: f.sketch, file: f.file })),
          active: () => sessions.active,
          select: (id) => selectFunction(id),
          text: (id) => sessions.text(id),
          dirty: () => sessions.dirtyIds(),
          apply: async (id, text) => {
            const fn = registry.get(id);
            if (!fn) throw new Error(`unknown function ${id}`);
            const r = await fn.apply(text);
            if (r.diagnostics) sessions.setDiagnostics(id, r.diagnostics);
            return { status: r.status, diagnostics: r.diagnostics?.length ?? null };
          },
          diagnostics: (id) => sessions.diagnostics(id),
        },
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
  }, [loaded, registry, sessions, selectFunction]);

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
              docKey={active.id}
              onChange={file.onEditorChange}
              diagnostics={diagnostics}
              onApply={(text) => void applyActive(active, text)}
              onSave={file.save}
            />
          }
        />
      </div>
      <DiagnosticsPanel
        diagnostics={diagnostics}
        onRestartCompiler={() => {
          // Respawn the compiler, then re-apply the active function's text so it recovers at once.
          void window.api?.compiler.restart().then(() => {
            const text = sessions.text(active.id);
            if (text !== null) void applyActive(active, text);
          });
        }}
      />
      <StatusBar
        apiMissing={file.apiMissing}
        conflict={file.conflict}
        notice={fnNotice ?? file.notice}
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
        functionSwitcher={{ functions, activeId: active.id, dirtyIds, onSelect: selectFunction }}
      />
      <CaptureDebugPanel open={debugOpen} />
    </main>
  );
}
