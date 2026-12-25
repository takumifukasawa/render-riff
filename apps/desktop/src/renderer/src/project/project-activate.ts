/**
 * The Project panel's one activation seam (PB04 `itemAction`: double-click / Enter), with the
 * PF03 review fixes, the window side passed in as plain functions (vitest
 * `project-activate.test.ts`):
 * - completeness F2: a shader / used SDF map shows its function AND brings the Code tab forward
 *   (`showFunction`: the panel runs `panel.show {id: code}` like the Inspector's Edit button).
 * - completeness F6: an item that does nothing says why (`status`, a role=status line), so a
 *   keyboard user hears the reason the tooltip gives a mouse user.
 * - concurrency C6 remainder: a repeat while the first is still running does nothing: a LUT the
 *   volume already uses is not set again (no second undo step, `applyLut` returns `same`), a
 *   recording whose play request is in flight is not asked again, a scene open marked `quiet`
 *   (PF02: a repeat of the open in flight, or another scene already opening) is not shown.
 */
import { itemAction, type ProjectItem } from './project-model';

type OpenResult =
  { ok: true; name: string; quiet?: true } | { ok: false; reason: string; quiet?: true };

export type ActivateDeps = {
  openFolder: (path: string) => void;
  showFunction: (id: string) => void;
  /** M3c: show the material in the Inspector. */
  showMaterial: (id: string) => void;
  /** M4R: show the post pass file in the Inspector. */
  showPost: (id: string) => void;
  /** null = applied, 'same' = the volume already uses it (nothing done), else why not. */
  applyLut: (path: string) => null | 'same' | { reason: string };
  openScene: (path: string) => Promise<OpenResult>;
  /** null = capture is not available in this window. */
  play: ((file: string) => Promise<unknown>) | null;
  error: (message: string | null) => void;
  status: (message: string | null) => void;
};

/** The requests still running (a repeat of one of these is ignored). */
export type ActivateGuard = { inFlight: Set<string> };
export const createActivateGuard = (): ActivateGuard => ({ inFlight: new Set() });

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Activates `item` (double-click / Enter). Resolves when what it started has finished. */
export async function activateProjectItem(
  guard: ActivateGuard,
  item: ProjectItem,
  d: ActivateDeps,
): Promise<void> {
  const a = itemAction(item);
  if (!a) {
    // F6: say why, also to a keyboard / screen-reader user
    d.error(null);
    d.status(`${item.name}: ${item.reason ?? 'nothing to open'}`);
    return;
  }
  if (a.kind === 'open-folder') return d.openFolder(a.path);
  if (a.kind === 'select-function') return d.showFunction(a.id);
  if (a.kind === 'select-material') return d.showMaterial(a.id);
  if (a.kind === 'select-post') return d.showPost(a.id);
  if (a.kind === 'load-lut') {
    const r = d.applyLut(a.path);
    if (r === null) d.error(null);
    else if (r !== 'same') d.error(`${item.name}: ${r.reason}`);
    return;
  }
  if (a.kind === 'open-scene') {
    const r = await d.openScene(a.path);
    if (r.quiet) return; // PF02 C6: a repeat / another open already running says it itself
    d.error(r.ok ? null : `${item.name}: ${r.reason}`);
    return;
  }
  const key = `play:${a.file}`;
  if (guard.inFlight.has(key)) return;
  if (!d.play) return d.error('capture is not available in this window');
  guard.inFlight.add(key);
  d.error(null);
  try {
    // the Source panel's double-click does the same (looped, as its Loop default)
    await d.play(a.file);
    d.status(`Playing ${a.file}`);
  } catch (e) {
    d.error(`play ${a.file} failed: ${errText(e)}`);
  } finally {
    guard.inFlight.delete(key);
  }
}
