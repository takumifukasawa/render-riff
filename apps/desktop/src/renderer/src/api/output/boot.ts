/**
 * The output window's external-API handlers (AI01, decision 0021 A1): the page's registry, the
 * core handlers (`rr.status.output`), connected to main (`window.api.control`). Booted by
 * host/output-boot.ts with the engine-side sources. Later modules (AI03 runtime reads, AI04
 * capture: `capture.frame`) register on `getOutputApiRegistry()`.
 */
import { API_INTERNAL } from '../../../../shared/api/methods-core';
import { DOCUMENT_INTERNAL } from '../../../../shared/api/methods-document';
import type { ControlApi } from '../../../../shared/preload-api';
import { getWindowCommands } from '../../commands/window-commands';
import { registerCommandApiHandlers } from '../commands-api';
import {
  connectApiHandlerRegistry,
  createApiHandlerRegistry,
  registerApiHandler,
  type ApiHandlerRegistry,
} from 'app-mcp-bridge/window';
import type { Scene } from '@render-riff/scene';
import type { SceneMirror } from '../../scene/scene-mirror';
import { CAPTURE_INTERNAL } from '../../../../shared/api/methods-capture';
import { captureOutputFrame, type OutputCaptureSources } from './capture';
import { registerOutputTimelineHandlers, type OutputTimelineSources } from './timeline';
import { registerOutputVfxHandlers } from './vfx';
import { registerOutputMaterialHandlers, type MaterialDocs } from './material';
import { registerOutputPostHandlers, type PostDocs } from './post';
import { registerOutputParamsHandlers, type ParamsApiSources } from './params';
import { registerOutputRemoteHandlers, type RemoteApiSources } from './remote';
import type { VfxDocs } from '../../stage3/vfx/vfx-docs';
import { sceneGetLiveAfter, sceneGetRuntimeAfter } from './scene';
import { outputStatusPart, type OutputStatusSources } from './status';

let registry: ApiHandlerRegistry | null = null;
let booted = false;

export function getOutputApiRegistry(): ApiHandlerRegistry {
  registry ??= createApiHandlerRegistry('output');
  return registry;
}

/** What the output's document handlers read (the engine service's scene mirror). */
export type OutputDocumentSources = {
  mirror: () => SceneMirror | null;
  /** SA08: the effective scene (authored + the scripts' override patch) of the mirror. */
  effective: (m: SceneMirror) => Scene;
  /** TL13: the effective scene of the mirror carries the timeline's values (see SceneGetWaitDeps). */
  settled?: (m: SceneMirror) => boolean;
  /** TL10: the engine service's timeline feature (`timeline.*` methods). */
  timeline?: OutputTimelineSources;
  /** G1c: the effect documents (`vfx.*` methods). */
  vfx?: VfxDocs | null;
  /** G5P4: the documents of `post/` (`post.*` methods). */
  post?: () => PostDocs | null;
  /** M2d: the documents of `materials/` (`material.*` methods). */
  material?: () => MaterialDocs | null;
  /** F5-8: the live params (`params.list` / `params.set`). */
  params?: ParamsApiSources;
  /** F5-8: the iPhone remote's state (`remote.get`). */
  remote?: RemoteApiSources;
};

export function bootOutputApi(
  status: OutputStatusSources,
  doc: OutputDocumentSources,
  capture: OutputCaptureSources | null = null,
  control: ControlApi | undefined = window.api?.control,
): void {
  if (booted) return;
  booted = true;
  const reg = getOutputApiRegistry();
  registerApiHandler(reg, API_INTERNAL.outputStatus, () => outputStatusPart(status));
  registerCommandApiHandlers(reg, getWindowCommands(), 'output'); // AI02 commands.list / run
  registerApiHandler(reg, DOCUMENT_INTERNAL.sceneGetRuntime, (p) =>
    sceneGetRuntimeAfter({ mirror: doc.mirror, playing: status.playing }, p),
  );
  registerApiHandler(reg, DOCUMENT_INTERNAL.sceneGetLive, (p) =>
    sceneGetLiveAfter(
      {
        mirror: doc.mirror,
        playing: status.playing,
        effective: doc.effective,
        ...(doc.settled ? { settled: doc.settled } : {}),
      },
      p,
    ),
  );
  if (doc.timeline) registerOutputTimelineHandlers(reg, doc.timeline); // TL10 timeline.*
  if (doc.vfx) {
    const vfx = doc.vfx;
    registerOutputVfxHandlers(reg, () => vfx); // G1c vfx.*
  }
  if (doc.post) registerOutputPostHandlers(reg, doc.post); // G5P4 post.*
  if (doc.material) registerOutputMaterialHandlers(reg, doc.material); // M2d material.*
  if (doc.params) registerOutputParamsHandlers(reg, doc.params); // F5-8 params.*
  if (doc.remote) registerOutputRemoteHandlers(reg, doc.remote); // F5-8 remote.get
  if (capture)
    registerApiHandler(reg, CAPTURE_INTERNAL.frame, (p) => captureOutputFrame(capture, p));
  connectApiHandlerRegistry(reg, control);
}
