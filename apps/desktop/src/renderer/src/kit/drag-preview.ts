/**
 * Designed drag preview (UI03, decision 0017: no OS drag ghost): `setDragPreview` swaps the
 * browser's translucent snapshot of the dragged element for a small kit-styled chip (`rr-drag-
 * preview`, tokens only) carrying the item's name. The chip must be in the DOM for the browser to
 * snapshot it, so it is added off-screen and removed on the next tick (the snapshot is taken
 * synchronously inside dragstart). Where the drag has no data transfer (a test) it does nothing.
 */

type DragStartLike = { dataTransfer: Pick<DataTransfer, 'setDragImage'> | null };

/** The label shown in the preview: the last path segment, never empty, bounded in length. */
export function dragPreviewLabel(name: string, max = 40): string {
  const leaf = name.split(/[\\/]/).filter(Boolean).pop() ?? name;
  const text = leaf.trim() || 'item';
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function setDragPreview(e: DragStartLike, name: string, doc: Document = document): void {
  const dt = e.dataTransfer;
  if (!dt || typeof dt.setDragImage !== 'function') return;
  const el = doc.createElement('div');
  el.className = 'rr-drag-preview';
  el.setAttribute('data-testid', 'kit-drag-preview');
  el.textContent = dragPreviewLabel(name);
  doc.body.append(el);
  dt.setDragImage(el, 0, 0);
  setTimeout(() => el.remove(), 0);
}
