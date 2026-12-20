/**
 * The editor window's console (U04, decision 0013): a bounded log of what happened (compile
 * results, capture link, MIDI devices, last-good restore, output placement, panics, file notices, refused scene edits).
 * Plain data + functions; one log per page (`getConsoleLog()`), fed by console/feeds.ts and shown
 * by console/ConsolePanel.tsx. Nothing here is persisted.
 */
import { useSyncExternalStore } from 'react';

export type ConsoleLevel = 'info' | 'warn' | 'error';

export type ConsoleSource =
  | 'compile'
  | 'capture'
  | 'midi'
  | 'last-good'
  | 'output'
  | 'panic'
  | 'gpu'
  | 'file'
  | 'playback'
  /** R415: a refused scene edit (scene/scene-refusals.ts). */
  | 'scene'
  /** R416: particles re-seeded (non-finite / beyond the bound), console/feeds.ts. */
  | 'particles'
  /** AI03: one external API call (method + outcome), written by `api.log`. */
  | 'api'
  /** SA03: a script (component instance / module system) threw on the output side. */
  | 'script';

export type ConsoleEntry = {
  level: ConsoleLevel;
  source: ConsoleSource;
  message: string;
  /** SB06: the project script (project-relative) the line is about: the Console offers Open. */
  file?: string;
};

export type ConsoleLine = ConsoleEntry & {
  /** Unique per log (React key). */
  id: number;
  /** ms since epoch. */
  time: number;
};

export type ConsoleLog = {
  capacity: number;
  /** Oldest first; replaced (never mutated) on every change, so it doubles as the snapshot. */
  lines: readonly ConsoleLine[];
  nextId: number;
  listeners: Set<() => void>;
};

export const CONSOLE_CAPACITY = 500;

export function createConsoleLog(capacity = CONSOLE_CAPACITY): ConsoleLog {
  return { capacity: Math.max(1, capacity), lines: [], nextId: 1, listeners: new Set() };
}

function notify(log: ConsoleLog): void {
  for (const l of [...log.listeners]) l();
}

export function appendConsoleLog(log: ConsoleLog, entry: ConsoleEntry, now = Date.now()): void {
  const line: ConsoleLine = { ...entry, id: log.nextId++, time: now };
  const keep = log.lines.length >= log.capacity ? log.lines.slice(-(log.capacity - 1)) : log.lines;
  log.lines = [...keep, line];
  notify(log);
}

export function clearConsoleLog(log: ConsoleLog): void {
  log.lines = [];
  notify(log);
}

export function linesConsoleLog(log: ConsoleLog): readonly ConsoleLine[] {
  return log.lines;
}

export function subscribeConsoleLog(log: ConsoleLog, cb: () => void): () => void {
  log.listeners.add(cb);
  return () => void log.listeners.delete(cb);
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Local wall-clock `HH:MM:SS`. */
export function formatConsoleTime(time: number): string {
  const d = new Date(time);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

let pageLog: ConsoleLog | null = null;

/** This page's console log (the editor window has one). */
export function getConsoleLog(): ConsoleLog {
  pageLog ??= createConsoleLog();
  return pageLog;
}

/** React: the lines of `log` (re-renders on every change). */
export function useConsoleLines(log: ConsoleLog = getConsoleLog()): readonly ConsoleLine[] {
  return useSyncExternalStore(
    (cb) => subscribeConsoleLog(log, cb),
    () => linesConsoleLog(log),
  );
}

export type ConsoleSummary = {
  /** The newest line (null: empty log). */
  latest: ConsoleLine | null;
  errors: number;
};

/** U07: what the narrow window's one console line shows (the newest line + the error count). */
export function summarizeConsoleLog(lines: readonly ConsoleLine[]): ConsoleSummary {
  return {
    latest: lines.at(-1) ?? null,
    errors: lines.reduce((n, l) => n + (l.level === 'error' ? 1 : 0), 0),
  };
}
