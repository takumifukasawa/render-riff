/**
 * Main's handlers of the core methods (AI01, decision 0021 C): `rr.hello`'s result and
 * `rr.status`, which joins main's part (app, project) with each window's part (internal methods
 * `rr.status.editor` / `rr.status.output`). A window that is down or does not answer in time
 * leaves its fields null and shows as `down`. Plain Node, no Electron.
 */
import { basename } from 'node:path';
import {
  API_INTERNAL,
  type ApiHelloResult,
  type ApiStatus,
  type EditorStatusPart,
  type OutputStatusPart,
} from '../../shared/api/methods-core';
import { API_VERSION } from '../../shared/api/protocol';
import { RENDER_RIFF_API_IDENTITY } from './app-identity';
import type { ApiRouter } from './app-router';
import { helloOf, registerMainApiHandler } from 'app-mcp-bridge/host';

/** How long `rr.status` waits for each window's part. */
export const STATUS_PART_TIMEOUT_MS = 3000;

export type CoreHandlerDeps = {
  appVersion: string;
  mode: 'dev' | 'packaged';
  projectRoot: () => string;
};

export function helloResult(r: ApiRouter, deps: CoreHandlerDeps): ApiHelloResult {
  return helloOf(r, {
    name: RENDER_RIFF_API_IDENTITY.id,
    version: deps.appVersion,
    mode: deps.mode,
    apiVersion: API_VERSION,
  });
}

async function part<T>(p: Promise<unknown>): Promise<T | null> {
  try {
    return (await p) as T;
  } catch {
    return null;
  }
}

export async function readStatus(r: ApiRouter, deps: CoreHandlerDeps): Promise<ApiStatus> {
  const [editor, output] = await Promise.all([
    part<EditorStatusPart>(
      r.callWindow('editor', API_INTERNAL.editorStatus, null, STATUS_PART_TIMEOUT_MS),
    ),
    part<OutputStatusPart>(
      r.callWindow('output', API_INTERNAL.outputStatus, null, STATUS_PART_TIMEOUT_MS),
    ),
  ]);
  const root = deps.projectRoot();
  return {
    app: { version: deps.appVersion, mode: deps.mode },
    project: { root, name: basename(root) },
    scene: editor?.scene ? { name: editor.scene } : null,
    engine: output ? output.engine : null,
    // the editor owns Play (P404); the output's mirror when the editor is down
    playing: editor ? editor.playing : output ? output.playing : null,
    errors: editor ? editor.errors : null,
    panic: output ? output.panic : null,
    windows: { editor: editor ? 'up' : 'down', output: output ? 'up' : 'down' },
  };
}

/** Register `rr.status` (rr.hello is answered by the session itself, after the token check). */
export function registerCoreHandlers(r: ApiRouter, deps: CoreHandlerDeps): void {
  registerMainApiHandler(r, 'rr.status', () => readStatus(r, deps));
}
