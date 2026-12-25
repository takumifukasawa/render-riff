/**
 * Per-function editor state (T309): which function is active, each function's editor text vs the
 * text last loaded from / saved to disk (so unsaved edits survive switching), and its latest
 * diagnostics. Revision gating is per function too, inside each function's apply controller.
 * Pure TypeScript; `useSketchFile` feeds it, `App` reads it. vitest `sessions.test.ts`.
 */
import type { EditorDiagnostic } from '../diagnostics';

const NONE: readonly EditorDiagnostic[] = [];

interface Session {
  /** Text last loaded from / saved to disk (what "dirty" is measured against). */
  baseline: string;
  /** What the editor holds for this function. */
  text: string;
  diagnostics: readonly EditorDiagnostic[];
  /**
   * The text the editor last sent to the compiler for this function (`editor.apply`, with or
   * without the API's `text`), or null. Diagnostics ranges are offsets into the compiled text, so
   * `diagnostics.get` reads line / column from this, not from the editor text, which may differ.
   */
  applied?: string;
}

/** What to show when a function's file has just been (re)read from disk. */
export type LoadDecision =
  /** No unsaved edits: show the disk text. */
  | { kind: 'disk'; text: string; baseline: string }
  /** Unsaved edits kept (disk unchanged since they were made). */
  | { kind: 'draft'; text: string; baseline: string }
  /** Unsaved edits kept, but the file changed on disk meanwhile: ask the user (`disk`). */
  | { kind: 'conflict'; text: string; baseline: string; disk: string };
export type FunctionSessions = {
  readonly by: Map<string, Session>;
  readonly listeners: Set<() => void>;
  /** Functions whose file was loaded at least once. */
  readonly loadedIds: Set<string>;
  /** Running code (T411 `sources.current`) for functions not loaded yet: shown at their load. */
  readonly pendingLive: Map<string, string>;
  /**
   * PF01: functions whose file was renamed / moved to the trash from the Project panel, with what
   * happened (`sdf/a.glsl was renamed to sdf/b.glsl`). The next Save of such a function is refused
   * once with that note, so it never silently writes the old path back.
   */
  readonly gone: Map<string, string>;
  activeId: string;
};

export function createFunctionSessions(initialActive: string): FunctionSessions {
  const self: FunctionSessions = {
    by: new Map<string, Session>(),
    listeners: new Set<() => void>(),
    loadedIds: new Set<string>(),
    pendingLive: new Map<string, string>(),
    gone: new Map<string, string>(),
    activeId: initialActive,
  };
  return self;
}

export function activeFunctionSessions(self: FunctionSessions): string {
  return self.activeId;
}

/** Make `id` the active function. Returns false when it already was. */
export function selectFunctionSessions(self: FunctionSessions, id: string): boolean {
  if (id === self.activeId) return false;
  self.activeId = id;
  emitFunctionSessions(self);
  return true;
}

/**
 * `id`'s file was read from disk (first load, or again after switching back / an external
 * change). Unsaved edits win over the disk text; see `LoadDecision`.
 */
export function loadedFunctionSessions(
  self: FunctionSessions,
  id: string,
  disk: string,
): LoadDecision {
  const s = self.by.get(id);
  self.loadedIds.add(id);
  const live = self.pendingLive.get(id);
  self.pendingLive.delete(id);
  if ((!s || s.text === s.baseline) && live !== undefined && live !== disk) {
    // the output side runs other code than the file: show it, unsaved (T411)
    self.by.set(id, { baseline: disk, text: live, diagnostics: s?.diagnostics ?? NONE });
    emitFunctionSessions(self);
    return { kind: 'draft', text: live, baseline: disk };
  }
  if (!s || s.text === s.baseline) {
    self.by.set(id, { baseline: disk, text: disk, diagnostics: s?.diagnostics ?? NONE });
    return { kind: 'disk', text: disk, baseline: disk };
  }
  if (disk === s.baseline) return { kind: 'draft', text: s.text, baseline: s.baseline };
  return { kind: 'conflict', text: s.text, baseline: s.baseline, disk };
}

/**
 * The output side runs `text` for `id` (T411: `sources.current` when the editor (re)connects,
 * e.g. the last-good sources restored at start). A clean editor shows it as an unsaved draft over
 * the disk text; unsaved edits win. Before the function's first load it is kept for `loaded`.
 * Returns true when `id`'s text changed now (the caller re-shows it if it is the active one).
 */
export function offerLiveFunctionSessions(
  self: FunctionSessions,
  id: string,
  text: string,
): boolean {
  if (!self.loadedIds.has(id)) {
    self.pendingLive.set(id, text);
    return false;
  }
  const s = self.by.get(id);
  if (!s || s.text !== s.baseline || s.text === text) return false;
  s.text = text;
  emitFunctionSessions(self);
  return true;
}

/** The editor text of `id` changed (typing or a reload). Ignored before the first load. */
export function editedFunctionSessions(self: FunctionSessions, id: string, text: string): void {
  const s = self.by.get(id);
  if (!s || s.text === text) return;
  const was = s.text !== s.baseline;
  s.text = text;
  // Keystrokes do not notify; only a clean <-> dirty flip does (switcher marks).
  if (was !== (s.text !== s.baseline)) emitFunctionSessions(self);
}

/** Disk text became the baseline (saved, or the user kept their text over an external change). */
export function baselineIsFunctionSessions(self: FunctionSessions, id: string, text: string): void {
  const s = self.by.get(id);
  if (!s) return;
  s.baseline = text;
  emitFunctionSessions(self);
}

/** Replace both text and baseline (taking the disk version, test hooks). */
export function adoptedFunctionSessions(self: FunctionSessions, id: string, text: string): void {
  const s = self.by.get(id);
  self.by.set(id, { ...s, baseline: text, text, diagnostics: s?.diagnostics ?? NONE });
  emitFunctionSessions(self);
}

/** `id`'s text is being applied (compiled): its diagnostics' ranges point into `text`. */
export function applyingFunctionSessions(self: FunctionSessions, id: string, text: string): void {
  const s = self.by.get(id);
  if (s) s.applied = text;
  else self.by.set(id, { baseline: '', text: '', diagnostics: NONE, applied: text });
}

/** The text the last editor apply of `id` compiled (see `Session.applied`), else its editor text. */
export function diagnosticsTextFunctionSessions(self: FunctionSessions, id: string): string | null {
  const s = self.by.get(id);
  return s?.applied ?? s?.text ?? null;
}

export function textFunctionSessions(self: FunctionSessions, id: string): string | null {
  return self.by.get(id)?.text ?? null;
}

export function baselineFunctionSessions(self: FunctionSessions, id: string): string | null {
  return self.by.get(id)?.baseline ?? null;
}

export function isDirtyFunctionSessions(self: FunctionSessions, id: string): boolean {
  const s = self.by.get(id);
  return !!s && s.text !== s.baseline;
}

export function dirtyIdsFunctionSessions(self: FunctionSessions): string[] {
  return [...self.by.keys()].filter((id) => isDirtyFunctionSessions(self, id));
}

export function setDiagnosticsFunctionSessions(
  self: FunctionSessions,
  id: string,
  list: readonly EditorDiagnostic[],
): void {
  const s = self.by.get(id);
  if (s) s.diagnostics = list;
  else self.by.set(id, { baseline: '', text: '', diagnostics: list });
  // A diagnostics-only entry has no text yet: `loaded` treats text === baseline as clean.
  emitFunctionSessions(self);
}

export function diagnosticsFunctionSessions(
  self: FunctionSessions,
  id: string,
): readonly EditorDiagnostic[] {
  return self.by.get(id)?.diagnostics ?? NONE;
}

/** U05: those of `ids` whose current diagnostics are not empty (Project panel / tab error marks). */
export function errorIdsFunctionSessions(self: FunctionSessions, ids: readonly string[]): string[] {
  return ids.filter((id) => (self.by.get(id)?.diagnostics.length ?? 0) > 0);
}

/** PF01: `id`'s file was renamed / trashed in the Project panel (`note` says how). */
export function fileGoneFunctionSessions(self: FunctionSessions, id: string, note: string): void {
  self.gone.set(id, note);
  emitFunctionSessions(self);
}

/** PF01: what happened to `id`'s file, or null. */
export function goneFunctionSessions(self: FunctionSessions, id: string): string | null {
  return self.gone.get(id) ?? null;
}

/** PF01: the user was told (a Save was refused once); the next Save writes. */
export function clearGoneFunctionSessions(self: FunctionSessions, id: string): void {
  if (self.gone.delete(id)) emitFunctionSessions(self);
}

/**
 * PB06: function `from` is now `to` (an SDF map file renamed in the Project panel: its id comes
 * from the file name). Its editor state (text, unsaved edits, diagnostics) and its place as the
 * active function move with it. DA2: `to` has no unsaved text (`renameDraftProblem`).
 */
export function renamedFunctionSessions(self: FunctionSessions, from: string, to: string): void {
  if (from === to) return;
  const s = self.by.get(from);
  if (s) {
    self.by.set(to, s);
    self.by.delete(from);
  }
  if (self.loadedIds.delete(from)) self.loadedIds.add(to);
  const live = self.pendingLive.get(from);
  if (live !== undefined) {
    self.pendingLive.set(to, live);
    self.pendingLive.delete(from);
  }
  const gone = self.gone.get(from);
  if (gone !== undefined) {
    self.gone.set(to, gone);
    self.gone.delete(from);
  }
  if (self.activeId === from) self.activeId = to;
  emitFunctionSessions(self);
}

export function subscribeFunctionSessions(self: FunctionSessions, cb: () => void): () => void {
  self.listeners.add(cb);
  return () => void self.listeners.delete(cb);
}

function emitFunctionSessions(self: FunctionSessions): void {
  for (const l of [...self.listeners]) l();
}
