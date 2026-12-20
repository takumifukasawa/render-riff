/**
 * SB05 (decision 0022 E): main's safety net for the project scripts. Plain data + functions; the
 * Electron wiring is scripts-ipc.ts.
 *
 * - Trust: the first time a project's scripts would load on this machine, the editor asks once
 *   (a kit Dialog). The answer is kept per project folder in `<userData>/script-trust.json`; a
 *   closed prompt (Escape) holds for this session only. A denied project loads no scripts.
 * - Watchdog: the output window sends a heartbeat every second (`live` = project scripts may be
 *   running); no beat for `timeoutMs` (or Electron's `unresponsive`) while live = a hang.
 * - Crash-loop breaker: hang / crash reloads while scripts ran are counted; `max` within
 *   `windowMs` trips it.
 * - Gate: a hang stops the scripts until the next Play (`until: 'play'`); a tripped breaker until
 *   the user resumes them (`until: 'resume'`). `scripts:begin` asks the gate first.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { ScriptLoadPurpose } from '../shared/script-safety';

// --- trust store ------------------------------------------------------------------------------

export type TrustDecision = 'allow' | 'deny';

export type TrustStore = {
  readonly file: string;
  /** Project folder -> the remembered answer. */
  decisions: Map<string, TrustDecision>;
  /** Answers for this session only (a prompt closed without choosing). */
  session: Map<string, TrustDecision>;
};

type TrustFile = { version: 1; projects: Record<string, { decision: TrustDecision; at: string }> };

/** Reads `file` (missing / unreadable = nothing remembered). */
export async function readTrustStore(file: string): Promise<TrustStore> {
  const decisions = new Map<string, TrustDecision>();
  try {
    const j = JSON.parse(await readFile(file, 'utf8')) as Partial<TrustFile>;
    for (const [root, v] of Object.entries(j.projects ?? {}))
      if (v && (v.decision === 'allow' || v.decision === 'deny')) decisions.set(root, v.decision);
  } catch {
    // none yet
  }
  return { file, decisions, session: new Map() };
}

export function trustOf(s: TrustStore, root: string): TrustDecision | null {
  return s.session.get(root) ?? s.decisions.get(root) ?? null;
}

/** Records an answer; `remember` writes the file (atomically: temp + rename). */
export async function setTrust(
  s: TrustStore,
  root: string,
  decision: TrustDecision,
  remember: boolean,
  now: () => Date = () => new Date(),
): Promise<void> {
  s.session.delete(root);
  if (!remember) {
    s.session.set(root, decision);
    return;
  }
  s.decisions.set(root, decision);
  let prev: TrustFile['projects'];
  try {
    prev = (JSON.parse(await readFile(s.file, 'utf8')) as Partial<TrustFile>).projects ?? {};
  } catch {
    prev = {};
  }
  const out: TrustFile = {
    version: 1,
    projects: { ...prev, [root]: { decision, at: now().toISOString() } },
  };
  await mkdir(dirname(s.file), { recursive: true });
  const tmp = `${s.file}.tmp`;
  await writeFile(tmp, `${JSON.stringify(out, null, 2)}\n`, 'utf8');
  await rename(tmp, s.file);
}

/** Forget the answer for `root` (the prompt shows again on the next load). */
export function clearTrust(s: TrustStore, root: string): void {
  s.session.delete(root);
}

// --- crash-loop breaker -----------------------------------------------------------------------

export type CrashBreaker = {
  readonly max: number;
  readonly windowMs: number;
  readonly now: () => number;
  at: number[];
};

export const BREAKER_MAX = 3;
export const BREAKER_WINDOW_MS = 120_000;

export function createCrashBreaker(
  o: { max?: number; windowMs?: number; now?: () => number } = {},
): CrashBreaker {
  return {
    max: o.max ?? BREAKER_MAX,
    windowMs: o.windowMs ?? BREAKER_WINDOW_MS,
    now: o.now ?? Date.now,
    at: [],
  };
}

/** One hang / crash reload while scripts ran. True = the breaker trips (`max` within the window). */
export function noteCrashBreaker(b: CrashBreaker): boolean {
  const t = b.now();
  b.at = b.at.filter((x) => t - x <= b.windowMs);
  b.at.push(t);
  return b.at.length >= b.max;
}

export function resetCrashBreaker(b: CrashBreaker): void {
  b.at = [];
}

// --- watchdog ---------------------------------------------------------------------------------

export const WATCHDOG_TIMEOUT_MS = 8000;

type Timer = { cancel: () => void };

export type Watchdog = {
  readonly timeoutMs: number;
  readonly onHang: () => void;
  readonly schedule: (fn: () => void, ms: number) => Timer;
  timer: Timer | null;
  /** The hang was reported and no beat came since (reported once per silence). */
  fired: boolean;
};

export function createWatchdog(o: {
  timeoutMs?: number;
  onHang: () => void;
  schedule?: (fn: () => void, ms: number) => Timer;
}): Watchdog {
  return {
    timeoutMs: o.timeoutMs ?? WATCHDOG_TIMEOUT_MS,
    onHang: o.onHang,
    schedule:
      o.schedule ??
      ((fn, ms) => {
        const t = setTimeout(fn, ms);
        return { cancel: () => clearTimeout(t) };
      }),
    timer: null,
    fired: false,
  };
}

/** A sign of life: (re)arm the timer. */
export function beatWatchdog(w: Watchdog): void {
  w.timer?.cancel();
  w.fired = false;
  w.timer = w.schedule(() => {
    w.timer = null;
    fireWatchdog(w);
  }, w.timeoutMs);
}

/** A hang now (no beat in time, or Electron's `unresponsive`): `onHang` once per silence. */
export function fireWatchdog(w: Watchdog): void {
  if (w.fired) return;
  w.fired = true;
  w.timer?.cancel();
  w.timer = null;
  w.onHang();
}

/** The page went away (reload / crash / close): nothing to watch until it beats again. */
export function disarmWatchdog(w: Watchdog): void {
  w.timer?.cancel();
  w.timer = null;
  w.fired = false;
}

// --- gate -------------------------------------------------------------------------------------

export type ScriptStop = { reason: string; until: 'play' | 'resume' };

export type ScriptGate = {
  stopped: ScriptStop | null;
  /** Project scripts may be running in the output now (last heartbeat, or a load began). */
  live: boolean;
  breaker: CrashBreaker;
};

export function createScriptGate(breaker: CrashBreaker = createCrashBreaker()): ScriptGate {
  return { stopped: null, live: false, breaker };
}

/**
 * May a load of `purpose` run the scripts? A stop until Play ends on `play`; a stop until resume
 * only by `resumeScriptGate`. Returns the reason they stay off (null = go).
 */
export function admitScriptGate(g: ScriptGate, purpose: ScriptLoadPurpose): string | null {
  if (!g.stopped) return null;
  if (g.stopped.until === 'play' && purpose === 'play') {
    g.stopped = null;
    return null;
  }
  return g.stopped.reason;
}

export type GateEvent = { kind: 'hang'; timeoutMs: number } | { kind: 'crash'; reason: string };

/**
 * The output hung or crashed. Returns what to do: `reload` = reload the output without scripts
 * (a hang while scripts ran), `ignore` = not the scripts' doing (nothing ran), `default` = a crash:
 * the usual crash reload (the scripts are stopped first if the breaker tripped).
 */
export function noteScriptGate(
  g: ScriptGate,
  e: GateEvent,
): { action: 'reload' | 'ignore' | 'default'; message: string | null } {
  if (!g.live)
    return {
      action: e.kind === 'hang' ? 'ignore' : 'default',
      message:
        e.kind === 'hang'
          ? `[scripts] watchdog: the output window did not answer for ${e.timeoutMs / 1000} s with no project script running: left alone`
          : null,
    };
  g.live = false;
  const what =
    e.kind === 'hang'
      ? `the output window stopped answering for ${e.timeoutMs / 1000} s while project scripts ran (watchdog)`
      : `the output window crashed (${e.reason}) while project scripts ran`;
  const tripped = noteCrashBreaker(g.breaker);
  if (tripped) {
    g.stopped = {
      until: 'resume',
      reason: `Project scripts are stopped for this session: ${what}, ${g.breaker.at.length} times in ${Math.round(g.breaker.windowMs / 1000)} s. Fix the script, then File > Run Project Scripts.`,
    };
    return {
      action: e.kind === 'hang' ? 'reload' : 'default',
      message: `[scripts] ${g.stopped.reason}`,
    };
  }
  if (e.kind === 'crash') return { action: 'default', message: `[scripts] ${what}` };
  g.stopped = {
    until: 'play',
    reason: `Project scripts are stopped: ${what}; the output was reloaded without them. Play or Restart runs them again.`,
  };
  return { action: 'reload', message: `[scripts] ${g.stopped.reason}` };
}

/** The user asked to run the scripts again: every stop and the breaker's count are cleared. */
export function resumeScriptGate(g: ScriptGate): void {
  g.stopped = null;
  resetCrashBreaker(g.breaker);
}
