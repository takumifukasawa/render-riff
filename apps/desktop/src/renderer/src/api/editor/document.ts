/**
 * The editor window's document handlers of the external API (AI03, decision 0021 C): the
 * authored half of `scene.get`, `scene.apply`, `selection.get`, `console.read`, `diagnostics.get`
 * and `api.log`, registered on the page's registry with the page's sources.
 */
import type { SceneDoc } from '@render-riff/scene';
import { DOCUMENT_INTERNAL } from '../../../../shared/api/methods-document';
import type { SelectionGetResult } from '../../../../shared/api/methods-document';
import { getConsoleLog } from '../../console/console-log';
import { getEngineClient, latestEvent } from '../../host/engine-client';
import { getFunctionSessions, peekFunctionRegistry } from '../../editor/functions/app-functions';
import { getEditorScene } from '../../scene/scene-boot';
import {
  getScriptErrors,
  scriptDiagnostics,
  scriptLoadDiagnostics,
} from '../../scripts/script-errors';
import { NO_MAIN_STATUS, scriptsStatusOf } from '../../scripts/script-status';
import { getAppSelection } from '../../selection/selection';
import { registerApiHandler, type ApiHandlerRegistry } from 'app-mcp-bridge/window';
import { apiLog, consoleRead } from './console';
import { diagnosticsGet } from './diagnostics';
import { getAppRecorder, holdingDirectorOf } from '../../timeline/record-session';
import { sceneApply, sceneGetAuthored, sceneKeep } from './scene';

/** The open project's folder (R704: absolute diagnostics paths); null when unknown. */
async function projectRoot(): Promise<string | null> {
  try {
    return (await window.api?.project?.info())?.root ?? null;
  } catch {
    return null;
  }
}

/** The selection; with `doc`, without the entities that are in neither of its layers (AF1). */
export function selectionGet(
  items: readonly { kind: string; id: string }[],
  doc?: Pick<SceneDoc, 'scene' | 'runtime'>,
): SelectionGetResult {
  const has = (id: string) =>
    !doc || [doc.scene, doc.runtime].some((s) => s.entities.some((e) => e.id === id));
  return {
    items: items
      .filter((i) => i.kind !== 'entity' || has(i.id))
      .map((i) => ({ kind: i.kind, id: i.id })),
  };
}

export function registerEditorDocumentHandlers(reg: ApiHandlerRegistry): void {
  registerApiHandler(reg, DOCUMENT_INTERNAL.sceneGetAuthored, () =>
    sceneGetAuthored(getEditorScene()),
  );
  registerApiHandler(reg, 'scene.apply', (p) =>
    sceneApply(
      getEditorScene(),
      p,
      () => latestEvent('script.overrides')?.entities ?? [],
      () => latestEvent('script.overrides')?.timeline ?? [],
      (id, path) => {
        const rec = getAppRecorder();
        const scene = getEditorScene()?.store.doc.scene;
        return rec && scene ? holdingDirectorOf(rec, scene, id, path) : undefined;
      },
    ),
  );
  registerApiHandler(reg, 'scene.keep', (p) =>
    sceneKeep(getEditorScene(), p, (c) => void getEngineClient().send(c)),
  );
  registerApiHandler(reg, 'selection.get', () =>
    selectionGet(getAppSelection().items, getEditorScene()?.store.doc),
  );
  registerApiHandler(reg, 'console.read', (p) => consoleRead(getConsoleLog(), p));
  registerApiHandler(reg, 'diagnostics.get', async () => {
    const root = await projectRoot();
    const glsl = diagnosticsGet(peekFunctionRegistry(), getFunctionSessions(), root);
    // RV02 (0022 E): the script exceptions of the current run, stage Script; SB02: the project
    // scripts' load problems (the generation the output loaded last)
    return {
      diagnostics: [
        ...glsl.diagnostics,
        ...scriptLoadDiagnostics(latestEvent('scripts.state'), root),
        ...scriptDiagnostics(getScriptErrors(), root),
      ],
    };
  });
  // SB06: where the project scripts stand (main's trust / gate + the output's last load)
  registerApiHandler(reg, 'scripts.status', async () => {
    const main = (await window.api?.scriptTools?.status().catch(() => null)) ?? NO_MAIN_STATUS;
    return scriptsStatusOf(main, latestEvent('scripts.state'), getScriptErrors());
  });
  registerApiHandler(reg, DOCUMENT_INTERNAL.apiLog, (p) => apiLog(getConsoleLog(), p));
}
