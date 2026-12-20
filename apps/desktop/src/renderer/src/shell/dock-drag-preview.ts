/**
 * Designed drag preview for the dock's tab / group drags (UI07, decision 0017 "everything
 * designed"). dockview builds its own ghost for a tab drag (a clone of the tab with every computed
 * style inlined, `dv-tab-ghost-drag`) and, for a group drag, a "Multiple Panels (N)" pill with
 * inline colours; the library has no hook for the single-tab ghost. Both ghosts are handed to
 * `dataTransfer.setDragImage` inside dockview's own `dragstart` listener on the tab / header, so a
 * `dragstart` listener on the DOCUMENT (the event bubbles up to it afterwards) calls the kit's
 * `setDragPreview` last, and the last `setDragImage` wins: the preview is the kit chip with the
 * tab's name (`rr-drag-preview`, tokens only) like every other drag in the app.
 */
import { setDragPreview } from '../kit';

type Hit = { closest(selector: string): Hit | null; textContent: string | null };

/**
 * The name to show for a drag that starts on `target`: the dragged tab's label, or for a drag of
 * the group's header the label of its active (else first) tab; null when it is not a dock drag.
 */
export function dockDragLabel(target: Hit | null): string | null {
  const tab = target?.closest('.dv-tab');
  if (tab) return tab.textContent?.trim() || null;
  const header = target?.closest('.dv-tabs-and-actions-container') ?? null;
  const void_ = target?.closest('.dv-void-container');
  if (header && void_) {
    const el = header as unknown as ParentNode;
    const active = el.querySelector('.dv-tab.dv-active-tab') ?? el.querySelector('.dv-tab');
    return active?.textContent?.trim() || null;
  }
  return null;
}

/** Installs the preview for every dock drag of `doc`; returns the uninstall. */
export function installDockDragPreview(doc: Document = document): () => void {
  const onDragStart = (e: DragEvent) => {
    const t = e.target;
    const label = t instanceof Element ? dockDragLabel(t) : null;
    if (label) setDragPreview(e, label, doc);
  };
  doc.addEventListener('dragstart', onDragStart);
  return () => doc.removeEventListener('dragstart', onDragStart);
}
