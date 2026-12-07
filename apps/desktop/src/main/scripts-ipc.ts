/**
 * SB02 (decision 0022 E): the Electron side of the project scripts loader. The `rr-script:`
 * scheme is registered as privileged before ready (`registerScriptScheme`), its handler and the
 * output window's `scripts:begin` IPC after ready (`installScripts`), and a recursive watch of
 * `<project>/scripts` tells the output window a file changed (`scripts:changed`; the output
 * decides: Edit re-imports for the props schema, Play shows "changed: Restart to apply").
 *
 * The handler cannot tell which window asked (`protocol.handle` has no webContents); the editor
 * shares the CSP, but the API shims throw there (no `__rrScriptApi`) and it never imports them.
 */
import { ipcMain, protocol, type BrowserWindow } from 'electron';
import { watch, type FSWatcher } from 'node:fs';
import { join } from 'node:path';
import { CHANNELS } from '../shared/channels';
import { SCRIPT_SCHEME, SCRIPTS_DIR, type ScriptModulesInfo } from '../shared/scripts';
import { guardedHandle } from './ipc-guard';
import { syncProjectTypes, takeTypesNotes, type ProjectTypes } from './script-types';
import {
  beginScripts,
  createScriptServer,
  SCRIPT_HEADERS,
  serveScript,
  type ScriptServer,
} from './script-scheme';

/** A burst of saves (an editor writing a temp file, then renaming) is one change. */
export const SCRIPTS_CHANGE_DEBOUNCE_MS = 120;

/** Must run before `app.whenReady()` (Electron refuses a later registration). */
export function registerScriptScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: SCRIPT_SCHEME,
      privileges: { standard: true, secure: true, corsEnabled: true, supportFetchAPI: true },
    },
  ]);
}

/** The modules part of a `scripts:begin` request, keeping only well-formed entries. */
export function cleanModulesInfo(v: unknown): ScriptModulesInfo {
  const o = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>;
  const active: Record<string, string[]> = {};
  const a = o['active'];
  if (typeof a === 'object' && a !== null && !Array.isArray(a)) {
    for (const [name, names] of Object.entries(a as Record<string, unknown>))
      if (Array.isArray(names))
        active[name] = names.filter((n): n is string => typeof n === 'string');
  }
  const inactive = Array.isArray(o['inactive'])
    ? (o['inactive'] as unknown[]).filter((n): n is string => typeof n === 'string')
    : [];
  return { active, inactive };
}

/**
 * Calls `onChange` (debounced) when anything under `<root>/scripts` changes, including the folder
 * itself appearing / going. Returns stop.
 */
export function watchScripts(root: string, onChange: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const fire = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      onChange();
    }, SCRIPTS_CHANGE_DEBOUNCE_MS);
  };
  let inner: FSWatcher | null = null;
  const armInner = () => {
    inner?.close();
    inner = null;
    try {
      inner = watch(join(root, SCRIPTS_DIR), { recursive: true }, () => fire());
      inner.on('error', () => {
        inner?.close();
        inner = null;
      });
    } catch {
      inner = null; // no scripts folder (yet)
    }
  };
  armInner();
  let outer: FSWatcher | null = null;
  try {
    outer = watch(root, (_ev, name) => {
      if (name !== SCRIPTS_DIR) return;
      armInner();
      fire();
    });
    outer.on('error', () => {});
  } catch {
    outer = null;
  }
  return () => {
    if (timer) clearTimeout(timer);
    inner?.close();
    outer?.close();
  };
}

/** After ready: the scheme handler, `scripts:begin` and the watcher. `output()` = the window. */
export function installScripts(
  root: () => string,
  output: () => BrowserWindow | null,
  log: (line: string) => void,
  types?: ProjectTypes,
): { server: ScriptServer; dispose: () => void } {
  const server = createScriptServer(root);
  protocol.handle(SCRIPT_SCHEME, (req) => {
    const r = serveScript(server, req.url);
    if (r.status !== 200) log(`[scripts] ${req.url}: ${r.status} ${r.body}`);
    return new Response(r.body, { status: r.status, headers: SCRIPT_HEADERS });
  });
  guardedHandle(
    ipcMain,
    CHANNELS.scriptsBegin,
    async (_e, modules: unknown) => {
      const info = cleanModulesInfo(modules);
      // SB04: the enabled modules decide which `.d.ts` exist (rewritten when the set changed)
      if (types) await syncProjectTypes(types, Object.keys(info.active));
      const b = await beginScripts(server, info);
      const notes = types ? takeTypesNotes(types) : [];
      if (notes.length > 0) b.notes = notes;
      for (const d of b.diagnostics)
        log(`[scripts] ${d.file}:${d.line ?? '?'}:${d.col ?? '?'} ${d.message}`);
      return b;
    },
    ['output'],
  );
  const dispose = watchScripts(root(), () => {
    const w = output();
    if (w && !w.webContents.isDestroyed()) w.webContents.send(CHANNELS.scriptsChanged);
  });
  return { server, dispose };
}
