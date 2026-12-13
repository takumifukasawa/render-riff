/**
 * EDITOR window (TBR3a, decision 0031 D16): sends the window's selection to the output
 * (`editor.selection`, host/selection-link.ts) on change and on every new link, so the output
 * computes the selected entities' effective values with or without a Scene view tab.
 */
import { onEngineLink } from '../host/editor-boot';
import { getEngineClient } from '../host/engine-client';
import { createSelectionLink, offerSelectionLink, selectedEntityIds } from '../host/selection-link';
import { getAppSelection, subscribeSelection } from './selection';

let booted = false;

/** Once per page. */
export function bootSelectionLink(): void {
  if (booted) return;
  booted = true;
  const s = createSelectionLink((cmd) => getEngineClient().send(cmd));
  const sel = getAppSelection();
  let link: number | null = null;
  let links = 0;
  const offer = () => void offerSelectionLink(s, selectedEntityIds(sel.items), link);
  subscribeSelection(sel, offer);
  onEngineLink((up) => {
    link = up ? ++links : null;
    offer();
  });
}
