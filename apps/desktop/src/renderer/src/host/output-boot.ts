/**
 * Output-window boot (T411, decision 0011 #2): the engine side lives here and only here (render
 * host = the ONE GPUDevice + rAF loop, Engine, engine service, MIDI input, compiler client,
 * last-good). It is served to:
 *
 * - the EDITOR window over a `MessagePort` (main links the two pages; a new port replaces the
 *   previous editor port, so an editor reload / crash never stops this page);
 * - this page's own small UI (stage-3 canvas shell, capture debug view) over in-process ports.
 */
import { bootOutputApi } from '../api/output/boot';
import { serveDocCalls } from '../api/output/doc-call';
import { createMaterialDocs } from '../api/output/material';
import { createPostDocs } from '../api/output/post';
import { bootVfxDocs } from '../stage3/vfx/vfx-docs-boot';
import { readbackCanvas, tapCaptureService } from '../api/output/capture';
import { appliedSceneSeq } from '../api/output/scene';
import { runRemoteTimelineOp } from '../api/output/timeline';
import { runVfxCall } from '../api/output/vfx';
import { recallRemotePreset, resolveInRegistries, type RecallPreset } from '../remote/preset';
import { getEngine } from '../engine';
import { getMidi } from '../midi';
import { getMidiTargetsStore, subscribeMidiTargets } from '../midi/targets-store';
import { AUTOSHOW as CAPTURE_DEBUG_AUTOSHOW } from '../capture/view/shortcut';
import { getCaptureHub } from '../capture/shared-sources';
import { getDebugSource } from '../capture/view/source';
import { audioUrl } from '../../../shared/audio-files';
import type { CaptureStatus } from '../../../shared/capture';
import { scriptUrl } from '../../../shared/scripts';
import { getAppHost } from './app-host';
import { setEngineClient } from './engine-client';
import { renameProjectDoc } from './doc-rename';
import { createEditorLink } from './editor-link';
import { onEnginePort } from './engine-port';
import { startEngineService, type EngineService } from './engine-service';
import { getOutputSurfaces } from './surfaces';
import {
  createEngineClient,
  createEngineEndpoint,
  createInProcessPorts,
  type EndpointPort,
} from './transport';

let service: EngineService | null = null;

export function bootOutput(): void {
  if (service) return;
  const endpoint = createEngineEndpoint();
  // this page's UI
  const [ui, engineSide] = createInProcessPorts();
  const local = createEngineClient(ui);
  const capture = window.api?.capture;
  // F5-8: `remote.get` answers the link this window last heard
  let lastCapture: CaptureStatus | null = null;
  capture?.onStatus((st) => (lastCapture = st));
  // F5-3b: the iPhone remote (passive until a phone opens it): the window's capture hub, main's layout
  const hub = getCaptureHub();
  const remoteLayout = window.api?.remoteLayout;
  // F5-R1: the Mac recalls a remote.json preset (Remote panel `remote.preset`, API `remote.preset`)
  const recallPreset: RecallPreset = async (name, opts) => {
    const layout = await remoteLayout?.get();
    const params = service?.apiParams();
    if (!layout || !params) return { ok: false, message: 'no remote layout in this window' };
    const r = recallRemotePreset(layout.layout, resolveInRegistries(params.registries), name, opts);
    if (r.ok) for (const w of r.warnings) console.warn(w);
    return r;
  };
  // G1c / G3-1b: the effect documents (the `vfx.*` API and the editor's `vfx.call` / `vfx.changed`)
  // VM1: what each MIDI slot drives (the defaults + the project's own assignments)
  const midiTargets = getMidiTargetsStore();
  const logMidiTargets = () => {
    for (const p of midiTargets.view.problems) {
      const at = p.slot === null ? '' : ` slot ${p.slot} (its default is used)`;
      console.warn(`[midi] project.json${at}: ${p.reason}`);
    }
  };
  let midiProblems = midiTargets.view.problems;
  subscribeMidiTargets(midiTargets, () => {
    if (JSON.stringify(midiProblems) === JSON.stringify(midiTargets.view.problems)) return;
    midiProblems = midiTargets.view.problems;
    logMidiTargets();
  });
  const vfxDocs = bootVfxDocs(
    window.api?.sketch,
    () => service?.timelineFiles() ?? [],
    () => midiTargets.view.targets,
    () => service?.scene ?? null,
  );
  service = startEngineService({
    endpoint,
    host: getAppHost(),
    engine: getEngine(),
    surfaces: getOutputSurfaces(),
    compiler: window.api?.compiler,
    sketch: window.api?.sketch,
    textures: window.api?.textures,
    lastGood: window.api?.lastGood,
    sessionValues: window.api?.sessionValues,
    // SB02: the project scripts loader (main serves scripts/** over rr-script:)
    scripts: window.api?.scripts,
    // CA4: the audio clock (background flag, audio list, A/V offset)
    outputAudio: window.api?.outputAudio,
    // F6-4: the Electron-only pieces the service takes as arguments (main serves the schemes)
    audioUrl,
    scriptUrl: window.api?.scripts?.url ?? scriptUrl,
    capture: {
      onStatus: capture ? (cb) => capture.onStatus(cb) : undefined,
      source: getDebugSource,
    },
    versions: window.api?.versions,
    midi: getMidi(),
    midiTargets: {
      get: () => midiTargets.view,
      subscribe: (cb) => subscribeMidiTargets(midiTargets, cb),
    },
    vfx: { docs: vfxDocs, call: (method, params) => runVfxCall(() => vfxDocs, method, params) },
    ...(hub && remoteLayout
      ? {
          remote: {
            hub,
            layout: remoteLayout,
            timeline: (op) => {
              if (service) void runRemoteTimelineOp(service.timeline, op, (l) => console.warn(l));
            },
          },
        }
      : {}),
    captureDebugOpen: CAPTURE_DEBUG_AUTOSHOW,
  });
  endpoint.handle('remote.preset', ({ name }) => recallPreset(name));
  endpoint.connect(engineSide);
  setEngineClient(local);
  // the editor window (one at a time: a new link replaces the old one; R413: a link-down notice
  // from main drops it and closes the Scene view tab)
  const editor = createEditorLink({
    connect: (port: EndpointPort) => endpoint.connect(port),
    linkSceneTab: (frames) => service?.linkSceneTab(frames),
    linkGameTab: (frames) => service?.linkGameTab(frames),
    log: (l) => console.info(l),
  });
  onEnginePort(
    (port, frames, game) => editor.link(port, frames, game),
    () => editor.down(),
  );
  // AI01 (decision 0021): answer the external API's calls routed to this window
  const engine = getEngine();
  const host = getAppHost();
  // G5P4: the files of `post/` as documents (`post.*`)
  const { sketch, compiler } = window.api ?? {};
  const postDocs =
    sketch && compiler
      ? createPostDocs({
          sketch,
          compile: (req) => compiler.compile(req),
          passes: () => service?.postPassesHandle() ?? null,
        })
      : null;
  // M2d: the files of `materials/` (`material.*`)
  const materialDocs =
    sketch && compiler
      ? createMaterialDocs({
          sketch,
          compile: (req) => compiler.compile(req),
          materials: () => service?.materialsHandle() ?? null,
          entities: () => {
            const m = service?.scene;
            // as drawn: a script may have given a mesh another material
            return m ? [...service!.liveScene(m).entities, ...m.runtime.entities] : [];
          },
        })
      : null;
  // M3b: the same documents for the editor (`doc.call` / `doc.changed`)
  endpoint.handle('doc.rename', (item) =>
    renameProjectDoc(
      {
        material: materialDocs,
        post: postDocs,
        materials: () => service?.materialsHandle() ?? null,
        passes: () => service?.postPassesHandle() ?? null,
      },
      item,
    ),
  );
  serveDocCalls({
    endpoint,
    events: local,
    sketch,
    docs: { material: materialDocs, post: postDocs },
  });
  bootOutputApi(
    {
      engine: () => engine.status,
      playing: () => service?.playing() ?? false,
      panic: () => host.panic.mode(),
      sceneSeq: () => appliedSceneSeq(service?.scene ?? null),
    },
    {
      mirror: () => service?.scene ?? null,
      effective: (m) => service?.liveScene(m) ?? m.scene,
      settled: (m) => service?.timeline.settled(m.seq) ?? true, // TL13
      timeline: () => service?.timeline ?? null, // TL10
      // G1c: the effect files (`vfx.*`)
      vfx: vfxDocs,
      post: () => postDocs,
      material: () => materialDocs,
      // F5-8: `params.*` over the remote's lookup, `remote.get`
      params: () => service?.apiParams() ?? null,
      remote: {
        remote: () => service?.remote() ?? null,
        capture: () => lastCapture,
        recall: recallPreset,
      },
    },
    // AI04: capture taps exist only while a capture is pending
    {
      appliedSeq: () => appliedSceneSeq(service?.scene ?? null),
      onFrame: (target, cb) => tapCaptureService(service, target, cb),
      sceneView: () => service?.sceneViewState() ?? 'tabClosed',
      readback: readbackCanvas,
    },
  );
}

/** Engine-side handle for the output page's dev / test hooks (not for UI code). */
export function getEngineService(): EngineService | null {
  return service;
}
