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
import { realpath } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { CHANNELS } from '../shared/channels';
import { SCRIPT_SCHEME, SCRIPTS_DIR, type ScriptModulesInfo } from '../shared/scripts';
import {
  isScriptLoadPurpose,
  isScriptTrustAnswer,
  scriptTrustPowers,
  type ScriptLoadPurpose,
  type ScriptTrustAsk,
} from '../shared/script-safety';
import {
  isScriptOpenRequest,
  type ScriptOpenResult,
  type ScriptsMainStatus,
} from '../shared/script-tools';
import { guardedHandle, guardedOn } from './ipc-guard';
import { openScriptFile } from './script-open';
import { readProject } from './project-function-files';
import { syncProjectTypes, takeTypesNotes, type ProjectTypes } from './script-types';
import {
  beginScripts,
  beginWithoutScripts,
  createScriptServer,
  listScriptFiles,
  SCRIPT_HEADERS,
  serveScript,
  type ScriptServer,
} from './script-scheme';
import {
  admitScriptGate,
  beatWatchdog,
  createWatchdog,
  disarmWatchdog,
  fireWatchdog,
  noteScriptGate,
  resumeScriptGate,
  setTrust,
  trustOf,
  type ScriptGate,
  type TrustStore,
  type Watchdog,
} from './script-safety';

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

let lastModules: ScriptModulesInfo | null = null;

/**
 * F6-8: the modules the output named at its last `scripts:begin` (null: it never loaded the
 * scripts in this run). The export rewrites the scripts' imports against the same list.
 */
export const lastScriptModulesInfo = (): ScriptModulesInfo | null => lastModules;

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

/** SB05: what `installScripts` needs for the trust prompt, the watchdog and the breaker. */
export type ScriptSafetyDeps = {
  trust: TrustStore;
  gate: ScriptGate;
  editor: () => BrowserWindow | null;
  /** No prompt: every project is trusted (e2e / test builds; `RENDER_RIFF_SCRIPT_TRUST`). */
  trustAll: boolean;
  /** The watchdog's timeout (ms; default `WATCHDOG_TIMEOUT_MS`). */
  watchdogMs?: number;
};

/** SB05: main's side of the safety net (index.ts calls these from the output window's events). */
export type ScriptSafety = {
  /**
   * The output renderer went away. True = handled here: the watchdog's own kill, reloaded here
   * (not counted by the crash reload guard).
   */
  outputGone(reason: string): boolean;
  /** The output page started loading (a reload): nothing to watch until it beats again. */
  outputLoading(): void;
  /** Electron's `unresponsive` on the output window. */
  outputUnresponsive(): void;
  /** File > Run Project Scripts: ask for trust if not given, clear every stop, load again. */
  resume(): Promise<void>;
  /** MS1: the user declined this project's scripts (false: trusted, or not asked yet). */
  denied(): Promise<boolean>;
  watchdog: Watchdog;
};

const PROMPT_DENIED =
  'Project scripts are off: they are not trusted on this machine. File > Run Project Scripts... asks again.';

async function projectKey(root: string): Promise<string> {
  try {
    return await realpath(root);
  } catch {
    return root;
  }
}

/** Unpackaged builds only: `RENDER_RIFF_SCRIPT_TRUST=allow` trusts every project, `ask` prompts. */
export function trustAllFromEnv(env: NodeJS.ProcessEnv, isPackaged: boolean): boolean {
  if (isPackaged) return false;
  const v = env['RENDER_RIFF_SCRIPT_TRUST'];
  if (v === 'allow') return true;
  if (v === 'ask') return false;
  return env['RENDER_RIFF_E2E'] === '1'; // e2e: no prompt unless a test asks for it
}

/** Unpackaged builds only: `RENDER_RIFF_SCRIPT_WATCHDOG_MS` (e2e: a short timeout). */
export function watchdogMsFromEnv(env: NodeJS.ProcessEnv, isPackaged: boolean): number | undefined {
  if (isPackaged) return undefined;
  const n = Number(env['RENDER_RIFF_SCRIPT_WATCHDOG_MS']);
  return Number.isFinite(n) && n >= 500 ? n : undefined;
}

/** After ready: the scheme handler, `scripts:begin` and the watcher. `output()` = the window. */
/**
 * SC04: the project's `settings.modules` as written (undefined when there is no project.json).
 * Throws, with the reason logged, when project.json is unreadable or unusable (every plugin on).
 */
export async function readProjectModules(
  root: string,
  log: (line: string) => void,
): Promise<unknown> {
  let r: Awaited<ReturnType<typeof readProject>>;
  try {
    r = await readProject(root);
  } catch (e) {
    // no project.json is a normal project (every plugin on); any other failure is reported
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return undefined;
    const reason = e instanceof Error ? e.message : String(e);
    log(`[scripts] project.json could not be read: ${reason}`);
    throw new Error(`project.json could not be read (${reason}): every plugin stays on`, {
      cause: e,
    });
  }
  if (!r.ok) {
    log(`[scripts] project.json is unusable: ${r.problem}`);
    throw new Error(`project.json is unusable (${r.problem}): every plugin stays on`);
  }
  return r.project.settings['modules'];
}

export function installScripts(
  root: () => string,
  output: () => BrowserWindow | null,
  log: (line: string) => void,
  types?: ProjectTypes,
  safety?: ScriptSafetyDeps,
  /** SB06: hands a project script to the OS's default app (e2e builds record the path). */
  openFile?: (abs: string) => Promise<void> | void,
  /** Decision 0042 §5: each read of `settings.modules` (undefined: absent / unusable, all on). */
  onModuleConfig?: (raw: unknown) => void,
): { server: ScriptServer; dispose: () => void; safety: ScriptSafety | null } {
  const server = createScriptServer(root);
  protocol.handle(SCRIPT_SCHEME, (req) => {
    const r = serveScript(server, req.url);
    if (r.status !== 200) log(`[scripts] ${req.url}: ${r.status} ${r.body}`);
    return new Response(r.body, { status: r.status, headers: SCRIPT_HEADERS });
  });
  const control = safety ? createSafety(safety, root, output, log) : null;
  guardedHandle(
    ipcMain,
    CHANNELS.scriptsBegin,
    async (_e, modules: unknown, purpose: unknown) => {
      const info = cleanModulesInfo(modules);
      lastModules = info; // F6-8: what the export checks the scripts' imports against
      // SB04: the enabled modules decide which `.d.ts` exist (rewritten when the set changed)
      if (types) await syncProjectTypes(types, Object.keys(info.active));
      // SB05: the trust prompt and the stops (watchdog, breaker) come first
      const refused = control
        ? await control.admit(isScriptLoadPurpose(purpose) ? purpose : 'schema')
        : null;
      const b = refused
        ? beginWithoutScripts(server, info, refused)
        : await beginScripts(server, info);
      if (control && !refused && b.files.length > 0) control.began();
      const notes = [...(types ? takeTypesNotes(types) : []), ...(control?.takeNotes() ?? [])];
      if (notes.length > 0) b.notes = notes;
      for (const d of b.diagnostics)
        log(`[scripts] ${d.file}:${d.line ?? '?'}:${d.col ?? '?'} ${d.message}`);
      return b;
    },
    ['output'],
  );
  // SC04: the project's `settings.modules`, read fresh from project.json at each load
  guardedHandle(
    ipcMain,
    CHANNELS.scriptsModuleConfig,
    async (): Promise<unknown> => {
      try {
        const raw = await readProjectModules(root(), log);
        onModuleConfig?.(raw);
        return raw;
      } catch (e) {
        onModuleConfig?.(undefined);
        throw e;
      }
    },
    ['output'],
  );
  // SB06: `scripts.status`' main half, and Open in editor (the path closed to <project>/scripts)
  guardedHandle(
    ipcMain,
    CHANNELS.scriptsStatus,
    async (): Promise<ScriptsMainStatus> => {
      const hasScripts = (await listScriptFiles(root())).length > 0;
      return control
        ? { hasScripts, ...(await control.status()) }
        : { hasScripts, trust: 'env', gate: { stopped: false, reason: null, until: null } };
    },
    ['editor'],
  );
  guardedHandle(
    ipcMain,
    CHANNELS.scriptsOpen,
    async (_e, req: unknown): Promise<ScriptOpenResult> => {
      if (!openFile) return { ok: false, reason: 'Open in editor is not available in this build' };
      if (!isScriptOpenRequest(req)) return { ok: false, reason: 'bad request' };
      const r = await openScriptFile(root(), req.file, openFile);
      if (!r.ok) log(`[scripts] open in editor failed: ${req.file}: ${r.reason}`);
      return r;
    },
    ['editor'],
  );
  const dispose = watchScripts(root(), () => notifyChanged(output));
  return { server, dispose, safety: control?.safety ?? null };
}

function notifyChanged(output: () => BrowserWindow | null): void {
  const w = output();
  if (w && !w.webContents.isDestroyed()) w.webContents.send(CHANNELS.scriptsChanged);
}

type PendingTrust = {
  ask: ScriptTrustAsk;
  key: string;
  done: Promise<boolean>;
  settle: (allow: boolean) => void;
};

function createSafety(
  d: ScriptSafetyDeps,
  root: () => string,
  output: () => BrowserWindow | null,
  log: (line: string) => void,
): {
  safety: ScriptSafety;
  admit: (purpose: ScriptLoadPurpose) => Promise<string | null>;
  began: () => void;
  status: () => Promise<Pick<ScriptsMainStatus, 'trust' | 'gate'>>;
  takeNotes: () => string[];
} {
  const { gate, trust } = d;
  let killing = false;
  let nextAsk = 1;
  let pending: PendingTrust | null = null;
  /** RB01: Console lines for the editor, carried by the next `scripts:begin`. */
  const notes: string[] = [];
  const sendEditor = (channel: string, payload: unknown) => {
    const w = d.editor();
    if (w && !w.webContents.isDestroyed()) w.webContents.send(channel, payload);
  };
  const watchdog = createWatchdog({
    ...(d.watchdogMs !== undefined ? { timeoutMs: d.watchdogMs } : {}),
    onHang: () => {
      const w = output();
      if (!w || w.webContents.isDestroyed()) return;
      // a breakpoint in the output's DevTools stops the page too: not a hang
      if (w.webContents.isDevToolsOpened()) {
        log(
          '[scripts] watchdog: the output window is not answering, its DevTools are open: left alone',
        );
        return;
      }
      const r = noteScriptGate(gate, { kind: 'hang', timeoutMs: watchdog.timeoutMs });
      if (r.message) log(r.message);
      if (r.action !== 'reload') return;
      // a hung page cannot unload: end its process; `outputGone` loads the page again in a new one
      killing = true;
      disarmWatchdog(watchdog);
      w.webContents.forcefullyCrashRenderer();
    },
  });
  /** The prompt for project folder `key` (one at a time; a second load waits for the same one). */
  const askTrust = (key: string, files: number): Promise<boolean> => {
    if (pending?.key === key) return pending.done;
    let settle: (allow: boolean) => void = () => {};
    const done = new Promise<boolean>((r) => (settle = r));
    const ask: ScriptTrustAsk = {
      id: nextAsk++,
      project: basename(key),
      root: key,
      files,
      powers: scriptTrustPowers(),
    };
    pending = { ask, key, done, settle };
    log(`[scripts] asking whether to run the scripts of ${key} (${files} file(s))`);
    sendEditor(CHANNELS.scriptsTrustAsk, ask);
    return done;
  };
  // RB02: the output asks too (a begin waiting for the prompt is not timed out)
  guardedHandle(ipcMain, CHANNELS.scriptsTrustPending, () => pending?.ask ?? null, [
    'editor',
    'output',
  ]);
  guardedHandle(
    ipcMain,
    CHANNELS.scriptsTrustAnswer,
    async (_e, a: unknown) => {
      if (!isScriptTrustAnswer(a) || !pending || pending.ask.id !== a.id) return;
      const p = pending;
      pending = null;
      const decision = a.allow ? 'allow' : 'deny';
      try {
        await setTrust(trust, p.key, decision, a.remember);
        log(
          `[scripts] ${p.key}: scripts ${a.allow ? 'allowed' : 'not allowed'}${a.remember ? '' : ' (this session)'}`,
        );
      } catch (e) {
        // RB01: the answer could not be saved (userData read-only / full): it holds for this
        // session, and the waiting load goes on all the same
        trust.session.set(p.key, decision);
        const why = `could not save the trust answer for ${p.key} (it holds until the app quits): ${e instanceof Error ? e.message : String(e)}`;
        log(`[scripts] ${why}`);
        notes.push(`scripts: ${why}`);
      } finally {
        sendEditor(CHANNELS.scriptsTrustSettled, p.ask.id);
        p.settle(a.allow);
      }
    },
    ['editor'],
  );
  guardedOn(ipcMain, CHANNELS.scriptsHeartbeat, (role, hb) => {
    if (role !== 'output') return;
    gate.live = (hb as { live?: unknown } | null)?.live === true;
    beatWatchdog(watchdog);
  });
  const admit = async (purpose: ScriptLoadPurpose): Promise<string | null> => {
    const r = root();
    const files = await listScriptFiles(r);
    if (files.length === 0) return null; // nothing to run: no prompt, no stop to report
    if (!d.trustAll) {
      const key = await projectKey(r);
      const t = trustOf(trust, key) ?? ((await askTrust(key, files.length)) ? 'allow' : 'deny');
      if (t === 'deny') return PROMPT_DENIED;
    }
    return admitScriptGate(gate, purpose);
  };
  const safety: ScriptSafety = {
    watchdog,
    outputGone: (reason) => {
      disarmWatchdog(watchdog);
      if (killing) {
        killing = false;
        const w = output();
        if (w && !w.webContents.isDestroyed()) w.webContents.reload();
        return true;
      }
      if (reason === 'clean-exit') return false;
      const r = noteScriptGate(gate, { kind: 'crash', reason });
      if (r.message) log(r.message);
      return false;
    },
    outputLoading: () => {
      disarmWatchdog(watchdog);
      gate.live = false;
    },
    outputUnresponsive: () => fireWatchdog(watchdog),
    resume: async () => {
      const key = await projectKey(root());
      if (trustOf(trust, key) !== 'allow') {
        const files = (await listScriptFiles(root())).length;
        if (files > 0 && !d.trustAll && !(await askTrust(key, files))) return;
      }
      resumeScriptGate(gate);
      log('[scripts] project scripts resumed (File > Run Project Scripts)');
      notifyChanged(output);
    },
    denied: async () => !d.trustAll && trustOf(trust, await projectKey(root())) === 'deny',
  };
  return {
    safety,
    admit,
    takeNotes: () => notes.splice(0),
    // SB06: trust of this project and the gate, for `scripts.status`
    status: async () => {
      const stop = gate.stopped;
      const trusted = trustOf(trust, await projectKey(root()));
      return {
        trust: d.trustAll
          ? 'env'
          : pending
            ? 'asking'
            : trusted === 'allow'
              ? 'allowed'
              : trusted === 'deny'
                ? 'denied'
                : 'unasked',
        gate: { stopped: stop !== null, reason: stop?.reason ?? null, until: stop?.until ?? null },
      };
    },
    // a load began: its top-level code runs now (the next heartbeat says more)
    began: () => {
      gate.live = true;
      beatWatchdog(watchdog);
    },
  };
}
