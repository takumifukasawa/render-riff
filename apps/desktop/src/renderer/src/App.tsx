import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { STAGE3_TOGGLE_LABEL } from '../../shared/stage3-toggle';
import type { EditorDiagnostic } from './editor/diagnostics';
import { applyEditableFunction, onEditorApplyQueued } from './editor/apply-command';
import { EditorView } from './editor/EditorView';
import { ErrorStrip } from './editor/ErrorStrip';
import { otherFailingFunctions } from './editor/error-strip-model';
import {
  FREE_PARTICLES_FUNCTION_ID,
  getFunctionRegistry,
  getFunctionSessions,
  syncMaterialFunctions,
  syncPostFunctions,
  syncSdfMapFunctions,
  syncVfxModuleFunctions,
  effectModuleFilesOf,
  VFX_MODULE_SKETCH,
  materialFileApplies,
  type FunctionRoute,
} from './editor/functions/app-functions';
import { sdfMapFiles } from '@render-riff/scene';
import { appSceneRegistry } from './scene/app-registry';
import { editorMaterials } from './scene/editor-materials';
import { getEditorScene, onEditorSceneReady } from './scene/scene-boot';
import { subscribeEditorSceneView } from './scene/use-editor-scene';
import {
  type EditableFunction,
  listFunctionRegistry,
  subscribeFunctionRegistry,
  findFunctionRegistry,
  cycleFunctionRegistry,
} from './editor/functions/registry';
import defaultAccelerationGlsl from './fixtures/acceleration-default.glsl?raw';
import { useDebugViewToggle } from './capture/view/shortcut';
import type { CommandArgs } from './commands/args-schema';
import { execCommand } from './commands/registry';
import { getWindowCommands, useCommand, useKeymap } from './commands/window-commands';
import { DeveloperPanel } from './developer/DeveloperPanel';
import { Inspector } from './inspector/Inspector';
import { SettingsPanel } from './settings/SettingsPanel';
import { MidiPanel } from './midi/MidiPanel';
import { ShowDeck } from './show/ShowDeck';
import { createAppPanels, PanelSlotsContext } from './shell/app-panels';
import { DockShell } from './shell/DockShell';
import { hiddenPanelsOf, useInactiveModules } from './shell/inactive-modules';
import { PANEL_IDS } from './shell/layouts';
import { useUiLayout } from './shell/useUiLayout';
import { EngineStatusLine } from './engine/EngineView';
import {
  getEngineClient,
  latestEvent,
  subscribeLatest,
  useEngineEvent,
} from './host/engine-client';
import { MEASURE_COUNT } from './live/measure';
import type { ApplySample } from './live/apply-metrics';
import type {} from './live/test-hooks'; // Window.__renderRiffTest typing only (erased)
import type {} from './live/soak-probes'; // Window.__renderRiffSoak typing only (erased)
import { Stage } from './layout/Stage';
import { Stage3Layer, useStage3Toggle } from './stage3/Stage3View';
import { useLook } from './look/useLook';
import { usePanicKeys } from './ui/FailureControl';
import { useParticlesCommands } from './ui/particles-commands';
import { usePlayState } from './play/play-commands';
import { isPlaying } from './play/play-mode';
import { LoadScreen } from './ui/LoadScreen';
import { appendConsoleLog, getConsoleLog } from './console/console-log';
import { applyEntry, startConsoleFeeds } from './console/feeds';
import { Header } from './header/Header';
import { TitleBar } from './chrome/TitleBar';
import { CommandPalette } from './palette/CommandPalette';
import { useSketchFile, type Notice } from './ui/useSketchFile';
import {
  setDiagnosticsFunctionSessions,
  activeFunctionSessions,
  diagnosticsFunctionSessions,
  dirtyIdsFunctionSessions,
  subscribeFunctionSessions,
  offerLiveFunctionSessions,
  selectFunctionSessions,
  textFunctionSessions,
  errorIdsFunctionSessions,
} from './editor/functions/sessions';
import { FunctionTabs } from './editor/functions/FunctionTabs';
import { ProjectPanel } from './project/ProjectPanel';
import { runPageProjectFlow } from './projects/project-commands';
import { ProjectPicker } from './projects/ProjectPicker';
import { ProjectDialogs } from './projects/ProjectDialogs';
import { ExportConfirm } from './export/ExportConfirm';
import { ScriptTrustPrompt } from './scripts/ScriptTrustPrompt';
import { useProject } from './projects/use-project';
import { TextContextMenu } from './kit';

const NOTICE_MS = 3000;
// Build-time switch. The hook module is only reachable through a dynamic import behind this
// constant, so a production build (flag unset) contains no `__renderRiffTest`. (The self-test
// runs in the output window, output-main.tsx.)
const TEST_HOOKS =
  import.meta.env.VITE_RENDER_RIFF_TEST_HOOKS === '1' ||
  import.meta.env.VITE_RENDER_RIFF_SELFTEST === '1';

const NO_SAMPLES: readonly ApplySample[] = [];

/** The editor window's panels (U02); one registry per page. */
const APP_PANELS = createAppPanels();

/**
 * UI <- engine wiring, once per page: a function's diagnostics (also from applies the editor did
 * not start, e.g. saved lane sources applied when the stage-3 view opens) land in its session.
 */
let wired = false;
function wireEngineEvents(): void {
  if (wired) return;
  wired = true;
  getEngineClient().on('function.diagnostics', (e) =>
    setDiagnosticsFunctionSessions(getFunctionSessions(), e.id, e.diagnostics),
  );
}

/**
 * T416: one editable function per SDF map file the scene document references (registered when
 * the document changes; see app-functions.ts `syncSdfMapFunctions`). Once per page.
 */
let sdfWired = false;
function wireSdfMapFunctions(
  registry: ReturnType<typeof getFunctionRegistry>,
  route: FunctionRoute,
) {
  if (sdfWired) return;
  sdfWired = true;
  const get = () => getEditorScene()?.store ?? null;
  const sync = () => {
    const s = get();
    if (s) syncSdfMapFunctions(registry, sdfMapFiles([s.doc.scene, s.doc.runtime]), route);
  };
  subscribeEditorSceneView(get, onEditorSceneReady, sync);
  sync();
}

/**
 * G2a-2: one editable function per custom module file the project's effect files name (read once
 * at boot and again when an effect file changes on disk; see app-functions.ts
 * `syncVfxModuleFunctions`). Once per page.
 */
let moduleWired = false;
function wireVfxModuleFunctions(
  registry: ReturnType<typeof getFunctionRegistry>,
  route: FunctionRoute,
) {
  const sketch = window.api?.sketch;
  if (moduleWired || !sketch) return;
  moduleWired = true;
  const sync = () =>
    void effectModuleFilesOf(sketch).then((files) =>
      syncVfxModuleFunctions(registry, files, route),
    );
  sketch.onExternalChange((c) => {
    if (c.name === VFX_MODULE_SKETCH && c.file?.endsWith('.vfx.json')) sync();
  });
  sync();
}

/**
 * M2c: one editable function per GLSL file the materials in use name. The output reads the
 * material files, so it says which (`material.files`); G5P3: so for the post passes (`post.files`).
 * Once per page.
 */
let materialsWired = false;
function wireMaterials(registry: ReturnType<typeof getFunctionRegistry>, route: FunctionRoute) {
  if (materialsWired) return;
  materialsWired = true;
  appSceneRegistry.materials = editorMaterials; // M2b-3: what a mesh does not store
  const sync = () =>
    void syncMaterialFunctions(registry, latestEvent('material.files')?.files ?? [], route);
  subscribeLatest('material.files', sync);
  sync();
  const syncPost = () =>
    void syncPostFunctions(registry, latestEvent('post.files')?.files ?? [], route);
  subscribeLatest('post.files', syncPost);
  syncPost();
}

/** Every function compiles + applies on the engine side (protocol `function.apply`). */
const engineRoute: FunctionRoute = async (id, text) => {
  const r = await getEngineClient().request('function.apply', { id, text });
  logApply(id, r.status);
  return { status: r.status, diagnostics: r.diagnostics };
};

/** The editable functions (stage-1 acceleration + every VFX lane's update); see app-functions.ts. */
function appRegistry() {
  wireEngineEvents();
  const registry = getFunctionRegistry({
    defaultText: () => defaultAccelerationGlsl,
    route: engineRoute,
  });
  wireSdfMapFunctions(registry, engineRoute);
  wireVfxModuleFunctions(registry, engineRoute);
  wireMaterials(registry, engineRoute);
  return registry;
}

/** U04: an apply reply in the console (failures arrive as `function.diagnostics`, console/feeds.ts). */
function logApply(id: string, status: Parameters<typeof applyEntry>[1]): void {
  const label = findFunctionRegistry(getFunctionRegistry(), id)?.label ?? id;
  const e = applyEntry(label, status);
  if (e) appendConsoleLog(getConsoleLog(), e);
}

/** V02 (decision 0013 addendum): a keyed action's buttons run the same command as its key. */
const runCommand = (id: string) => () => void execCommand(getWindowCommands(), id);

/** AI02: `editor.save` takes an optional `{ text }` (else the active text). */
const EDITOR_TEXT_ARGS: CommandArgs = {
  schema: {
    type: 'object',
    properties: { text: { type: 'string' } },
    additionalProperties: false,
  },
  optional: true,
};

/** `{ text }` of `editor.save`, or null. */
const textArg = (args: unknown): string | null => {
  const t = (args as { text?: unknown } | undefined)?.text;
  return typeof t === 'string' ? t : null;
};

export function App() {
  if (TEST_HOOKS) window.__renderRiffSoak?.count('App');
  useKeymap('editor');
  const look = useLook();
  usePanicKeys();
  useParticlesCommands(); // R416
  const project = useProject(); // PJ02: header name, first-start picker, recent list
  const playing = isPlaying(usePlayState());
  const [debugOpen] = useDebugViewToggle();
  const toggleDebug = runCommand('captureDebug.toggle');
  const [stage3Open] = useStage3Toggle();
  const ui = useUiLayout();
  const registry = appRegistry();
  const sessions = getFunctionSessions();
  // AI02: the document commands (scene / play / project, scene files) are registered at window
  // level by editor-main.tsx (startEditorDocumentCommands)
  const [functions, setFunctions] = useState<readonly EditableFunction[]>(() =>
    listFunctionRegistry(registry),
  );
  const [activeId, setActiveId] = useState(activeFunctionSessions(sessions));
  const [diagnostics, setDiagnostics] = useState<readonly EditorDiagnostic[]>(() =>
    diagnosticsFunctionSessions(sessions, activeFunctionSessions(sessions)),
  );
  const [dirtyIds, setDirtyIds] = useState<readonly string[]>([]);
  const [errorIds, setErrorIds] = useState<readonly string[]>([]);
  const [fnNotice, setFnNotice] = useState<Notice | null>(null);
  useEffect(
    () => subscribeFunctionRegistry(registry, () => setFunctions(listFunctionRegistry(registry))),
    [registry],
  );
  useEffect(() => {
    const sync = () => {
      setActiveId(activeFunctionSessions(sessions));
      setDiagnostics(diagnosticsFunctionSessions(sessions, activeFunctionSessions(sessions)));
      setDirtyIds(dirtyIdsFunctionSessions(sessions));
      setErrorIds(
        errorIdsFunctionSessions(
          sessions,
          listFunctionRegistry(registry).map((f) => f.id),
        ),
      );
    };
    sync();
    const offSessions = subscribeFunctionSessions(sessions, sync);
    const offRegistry = subscribeFunctionRegistry(registry, sync);
    return () => {
      offSessions();
      offRegistry();
    };
  }, [registry, sessions]);
  const active = functions.find((f) => f.id === activeId) ?? functions[0]!;
  const file = useSketchFile(active.sketch, window.api?.sketch, {
    file: active.file,
    ...(active.id === FREE_PARTICLES_FUNCTION_ID ? {} : { fallback: active.defaultText() }),
    sessions,
    fnId: active.id,
    onFile: (event, id, text) => {
      const fn = findFunctionRegistry(registry, id);
      if (fn && materialFileApplies(event, id, diagnosticsFunctionSessions(sessions, id)))
        void applyEditableFunction({ sessions: () => sessions }, fn, text).catch((e: unknown) =>
          appendConsoleLog(getConsoleLog(), {
            level: 'error',
            source: 'compile',
            message: `${fn.label}: ${e instanceof Error ? e.message : String(e)}`,
          }),
        );
    },
  });
  const doc = file.loaded?.text ?? null;
  const { adopt, showDraft } = file;

  // T411: the code the output side runs (sent when this window connects, e.g. after a reload or
  // the last-good restore) is shown as an unsaved draft where the editor is clean.
  // Each event is offered once (a later save / reload must not bring an older running text back).
  const live = useEngineEvent('sources.current');
  const offered = useRef<typeof live>(null);
  const shownLoaded = file.loaded !== null;
  useEffect(() => {
    if (!live || !shownLoaded || offered.current === live) return;
    offered.current = live;
    for (const [id, text] of Object.entries(live.sources)) {
      if (offerLiveFunctionSessions(sessions, id, text) && id === activeFunctionSessions(sessions))
        showDraft(text);
    }
  }, [live, sessions, showDraft, shownLoaded]);

  const selectFunction = useCallback(
    (id: string) => {
      if (findFunctionRegistry(registry, id)) selectFunctionSessions(sessions, id);
    },
    [registry, sessions],
  );
  const cycleFunction = (step: 1 | -1) => {
    const next = cycleFunctionRegistry(registry, activeFunctionSessions(sessions), step);
    if (next) selectFunctionSessions(sessions, next.id);
  };
  // Cmd/Ctrl+Shift+F (+Alt: previous), commands/keymap.ts
  useCommand('function.next', 'Next editable function', () => cycleFunction(1));
  useCommand('function.previous', 'Previous editable function', () => cycleFunction(-1));

  // U04: the console's feeds (compile errors, capture link, MIDI, panics, last good, output), once
  useEffect(
    () =>
      startConsoleFeeds(getConsoleLog(), {
        engine: getEngineClient(),
        scriptsState: () => latestEvent('scripts.state'),
        capture: window.api?.capture,
        placement: window.api?.placement,
        functionInfo: (id) => {
          const fn = findFunctionRegistry(registry, id);
          return fn ? { label: fn.label, text: textFunctionSessions(sessions, id) } : null;
        },
      }),
    [registry, sessions],
  );
  // file / function notices (Saved, Reloaded from disk, save failures, queued applies) as well
  const notice = fnNotice ?? file.notice;
  useEffect(() => {
    if (notice)
      appendConsoleLog(getConsoleLog(), {
        level: notice.kind === 'error' ? 'error' : 'info',
        source: 'file',
        message: notice.text,
      });
  }, [notice]);

  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(noticeTimer.current), []);
  // `editor.apply` is a window-level command (editor/apply-command.ts); a queued apply (the target
  // is not running) shows its note here
  useEffect(
    () =>
      onEditorApplyQueued((fn) => {
        clearTimeout(noticeTimer.current);
        setFnNotice({
          kind: 'info',
          text: `${fn.label}: not running, applied when it starts (open the stage-3 view: ${STAGE3_TOGGLE_LABEL})`,
        });
        noticeTimer.current = setTimeout(() => setFnNotice(null), NOTICE_MS * 2);
      }),
    [],
  );
  const applyActive = useCallback(
    (fn: EditableFunction, text: string) =>
      void applyEditableFunction({ sessions: () => sessions }, fn, text),
    [sessions],
  );

  // Cmd/Ctrl+Enter / Cmd/Ctrl+S in the code editor (commands/keymap.ts, `when: 'editorFocus'`).
  // Without `{ text }`: the active function's current text.
  const commandText = (args: unknown) => textArg(args) ?? textFunctionSessions(sessions, active.id);
  useCommand(
    'editor.save',
    'Save',
    (args) => {
      const text = commandText(args);
      if (text !== null) file.save(text);
    },
    undefined,
    { args: EDITOR_TEXT_ARGS },
  );

  const loaded = doc !== null;
  // The hook must not be re-installed when the shown function (and so `adopt`) changes: tests
  // would see `window.__renderRiffTest` vanish while the async re-install is in flight.
  const adoptRef = useRef(adopt);
  useEffect(() => {
    adoptRef.current = adopt;
  });
  useEffect(() => {
    if (!TEST_HOOKS || !loaded || !window.api) return;
    let mounted = true;
    let uninstall = () => {};
    void Promise.all([import('./live/test-hooks'), import('./scene/scene-test-hook')]).then(
      ([{ installEditorTestHooks }, { editorSceneTestHook }]) => {
        if (!mounted) return;
        uninstall = installEditorTestHooks({
          scene: editorSceneTestHook(),
          // Stage-1 hook: always the free-particles function; its text is put in the editor only
          // while that function is the one shown.
          adopt: (text) => {
            if (activeFunctionSessions(sessions) === FREE_PARTICLES_FUNCTION_ID)
              adoptRef.current(text);
          },
          functions: {
            list: () =>
              listFunctionRegistry(registry).map((f) => ({
                id: f.id,
                label: f.label,
                sketch: f.sketch,
                file: f.file,
              })),
            active: () => activeFunctionSessions(sessions),
            select: (id) => selectFunction(id),
            text: (id) => textFunctionSessions(sessions, id),
            dirty: () => dirtyIdsFunctionSessions(sessions),
            apply: async (id, text) => {
              const fn = findFunctionRegistry(registry, id);
              if (!fn) throw new Error(`unknown function ${id}`);
              const r = await fn.apply(text);
              if (r.diagnostics) setDiagnosticsFunctionSessions(sessions, id, r.diagnostics);
              return { status: r.status, diagnostics: r.diagnostics?.length ?? null };
            },
            diagnostics: (id) => diagnosticsFunctionSessions(sessions, id),
          },
        });
      },
    );
    return () => {
      mounted = false;
      uninstall();
    };
  }, [loaded, registry, sessions, selectFunction]);

  const samples = useEngineEvent('apply.metrics')?.samples ?? NO_SAMPLES;

  // `npm run measure` (VITE_RENDER_RIFF_MEASURE=N): scripted 1 + N applies on the engine side.
  const measureStarted = useRef(false);
  useEffect(() => {
    if (MEASURE_COUNT <= 0 || !loaded || measureStarted.current) return;
    measureStarted.current = true;
    getEngineClient().send({ type: 'dev.measure', count: MEASURE_COUNT });
  }, [loaded]);

  // decision 0042: the panels of plugins that are off (project.json settings.modules)
  const modules = useInactiveModules();
  const hiddenKey = hiddenPanelsOf(modules).join(',');
  const hiddenPanels = useMemo(() => (hiddenKey ? hiddenKey.split(',') : []), [hiddenKey]);

  if (doc === null)
    return (
      <LoadScreen message={file.loadError} apiMissing={file.apiMissing} onRetry={file.retry} />
    );
  const restartCompiler = () => {
    // Respawn the compiler, then re-apply the active function's text so it recovers at once.
    void getEngineClient()
      .request('compiler.restart', {})
      .then(() => {
        const text = textFunctionSessions(sessions, active.id);
        if (text !== null) void applyActive(active, text);
      });
  };
  // V02: Show sizes (32 px targets) and no developer readouts in the code panel
  const show = ui.state?.active === 'show';
  // U03: Inspector / Settings: the editor look controls (decision 0013)
  const lookProps = {
    look: look.look,
    onEdit: look.editLook,
    onStartFrom: look.startFrom,
    saveProblem: look.saveProblem,
    mode: look.mode,
    onToggleLayout: runCommand('layout.toggle'),
  };
  const slots = {
    // U04: the function tabs above the code (V01: the error strip is under the header), then the stage: code over the
    // image (overlay) or side by side (split, Cmd/Ctrl+Shift+L); the capture bar left for the iPhone panel (decision 0042)
    [PANEL_IDS.code]: (
      <div className="flex h-full w-full flex-col bg-vj-viewport">
        <FunctionTabs
          tall={show}
          functions={functions}
          activeId={active.id}
          dirtyIds={dirtyIds}
          errorIds={errorIds}
          onSelect={selectFunction}
        />
        <div className="relative min-h-0 flex-1">
          <Stage
            mode={look.mode}
            visual={
              // The frames are drawn in the output window (T411); here: the status line and, while
              // the stage-3 view is open, its input pad + HUD.
              <div className="absolute inset-0 bg-vj-viewport" data-slot="editor-visual">
                <EngineStatusLine show={show} />
                <Stage3Layer open={stage3Open} readouts={show} />
              </div>
            }
            editor={
              <EditorView
                doc={doc}
                reloadKey={file.loaded?.seq}
                docKey={active.id}
                onChange={file.onEditorChange}
                diagnostics={diagnostics}
                onApply={(text) => execCommand(getWindowCommands(), 'editor.apply', { text })}
                onSave={(text) => execCommand(getWindowCommands(), 'editor.save', { text })}
              />
            }
          />
        </div>
      </div>
    ),
    [PANEL_IDS.project]: (
      <ProjectPanel
        functions={functions}
        activeId={active.id}
        dirtyIds={dirtyIds}
        errorIds={errorIds}
        onSelect={selectFunction}
      />
    ),
    // U03: Post / Grade / Full pass / Render / Output / MIDI / Editor look (decision 0013)
    [PANEL_IDS.inspector]: <Inspector look={lookProps} />,
    [PANEL_IDS.settings]: <SettingsPanel look={lookProps} />,
    [PANEL_IDS.midi]: <MidiPanel look={lookProps} />,
    // U06: the Show layout's performance deck (editor looks, MIDI faders, output state)
    [PANEL_IDS.showDeck]: <ShowDeck active={ui.state?.active === 'show'} />,
    // U03: capture debug, GPU timings, apply metrics, failure details (Production only)
    [PANEL_IDS.developer]: (
      <DeveloperPanel debugOpen={debugOpen} onToggleDebug={toggleDebug} samples={samples} />
    ),
  };
  return (
    <main
      className="flex h-screen flex-col bg-vj-viewport"
      data-ui-layout={ui.state?.active ?? 'loading'}
      // P404 (decision 0015 Q112): tinted header + panel frames while playing (dock.css)
      data-playing={playing ? 'true' : 'false'}
    >
      {/* UI04: Windows / Linux draw their own title bar (frameless window); null elsewhere */}
      <TitleBar />
      {ui.state && <Header layout={ui.state.active} projectName={project.info?.name ?? ''} />}
      {/* V01 (decision 0013: always visible): outside the dock, so no tab state hides it */}
      {project.info?.showPicker && (
        <ProjectPicker
          recent={project.recent}
          onRun={(flow) => void runPageProjectFlow(flow, () => dirtyIdsFunctionSessions(sessions))}
          onRemove={project.removeRecent}
        />
      )}
      {/* UI04: the in-app folder browser and the import question (no OS dialogs) */}
      <ProjectDialogs />
      <ExportConfirm />
      {/* SB05: "Run this project's scripts?" (asked by main before the first load) */}
      <ScriptTrustPrompt />
      <TextContextMenu />
      <ErrorStrip
        diagnostics={diagnostics}
        text={textFunctionSessions(sessions, active.id)}
        apiMissing={file.apiMissing}
        conflict={file.conflict}
        notice={notice}
        onReload={file.reload}
        onKeepMine={file.keepMine}
        onRestartCompiler={restartCompiler}
        others={otherFailingFunctions(errorIds, active.id, functions)}
        onShowFunction={selectFunction}
        large={ui.state?.active === 'show'}
      />
      <div className="min-h-0 flex-1">
        {/* decision 0042: the dock waits for main's module state (a plugin that is off has no panel) */}
        {ui.state && modules.known && (
          <PanelSlotsContext.Provider value={slots}>
            <DockShell
              registry={APP_PANELS}
              layout={ui.state.active}
              docks={ui.state.docks}
              closed={ui.state.closed}
              onChange={ui.onDockChange}
              onLayout={ui.setLayout}
              hidden={hiddenPanels}
            />
          </PanelSlotsContext.Provider>
        )}
      </div>
      <CommandPalette />
    </main>
  );
}
