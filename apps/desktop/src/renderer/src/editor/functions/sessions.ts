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
}

/** What to show when a function's file has just been (re)read from disk. */
export type LoadDecision =
  /** No unsaved edits: show the disk text. */
  | { kind: 'disk'; text: string; baseline: string }
  /** Unsaved edits kept (disk unchanged since they were made). */
  | { kind: 'draft'; text: string; baseline: string }
  /** Unsaved edits kept, but the file changed on disk meanwhile: ask the user (`disk`). */
  | { kind: 'conflict'; text: string; baseline: string; disk: string };

export class FunctionSessions {
  private readonly by = new Map<string, Session>();
  private readonly listeners = new Set<() => void>();
  /** Functions whose file was loaded at least once. */
  private readonly loadedIds = new Set<string>();
  /** Running code (T411 `sources.current`) for functions not loaded yet: shown at their load. */
  private readonly pendingLive = new Map<string, string>();
  private activeId: string;

  constructor(initialActive: string) {
    this.activeId = initialActive;
  }

  get active(): string {
    return this.activeId;
  }

  /** Make `id` the active function. Returns false when it already was. */
  select(id: string): boolean {
    if (id === this.activeId) return false;
    this.activeId = id;
    this.emit();
    return true;
  }

  /**
   * `id`'s file was read from disk (first load, or again after switching back / an external
   * change). Unsaved edits win over the disk text; see `LoadDecision`.
   */
  loaded(id: string, disk: string): LoadDecision {
    const s = this.by.get(id);
    this.loadedIds.add(id);
    const live = this.pendingLive.get(id);
    this.pendingLive.delete(id);
    if ((!s || s.text === s.baseline) && live !== undefined && live !== disk) {
      // the output side runs other code than the file: show it, unsaved (T411)
      this.by.set(id, { baseline: disk, text: live, diagnostics: s?.diagnostics ?? NONE });
      this.emit();
      return { kind: 'draft', text: live, baseline: disk };
    }
    if (!s || s.text === s.baseline) {
      this.by.set(id, { baseline: disk, text: disk, diagnostics: s?.diagnostics ?? NONE });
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
  offerLive(id: string, text: string): boolean {
    if (!this.loadedIds.has(id)) {
      this.pendingLive.set(id, text);
      return false;
    }
    const s = this.by.get(id);
    if (!s || s.text !== s.baseline || s.text === text) return false;
    s.text = text;
    this.emit();
    return true;
  }

  /** The editor text of `id` changed (typing or a reload). Ignored before the first load. */
  edited(id: string, text: string): void {
    const s = this.by.get(id);
    if (!s || s.text === text) return;
    const was = s.text !== s.baseline;
    s.text = text;
    // Keystrokes do not notify; only a clean <-> dirty flip does (switcher marks).
    if (was !== (s.text !== s.baseline)) this.emit();
  }

  /** Disk text became the baseline (saved, or the user kept their text over an external change). */
  baselineIs(id: string, text: string): void {
    const s = this.by.get(id);
    if (!s) return;
    s.baseline = text;
    this.emit();
  }

  /** Replace both text and baseline (taking the disk version, test hooks). */
  adopted(id: string, text: string): void {
    const s = this.by.get(id);
    this.by.set(id, { baseline: text, text, diagnostics: s?.diagnostics ?? NONE });
    this.emit();
  }

  text(id: string): string | null {
    return this.by.get(id)?.text ?? null;
  }

  baseline(id: string): string | null {
    return this.by.get(id)?.baseline ?? null;
  }

  isDirty(id: string): boolean {
    const s = this.by.get(id);
    return !!s && s.text !== s.baseline;
  }

  dirtyIds(): string[] {
    return [...this.by.keys()].filter((id) => this.isDirty(id));
  }

  setDiagnostics(id: string, list: readonly EditorDiagnostic[]): void {
    const s = this.by.get(id);
    if (s) s.diagnostics = list;
    else this.by.set(id, { baseline: '', text: '', diagnostics: list });
    // A diagnostics-only entry has no text yet: `loaded` treats text === baseline as clean.
    this.emit();
  }

  diagnostics(id: string): readonly EditorDiagnostic[] {
    return this.by.get(id)?.diagnostics ?? NONE;
  }

  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => void this.listeners.delete(cb);
  }

  private emit(): void {
    for (const l of [...this.listeners]) l();
  }
}
