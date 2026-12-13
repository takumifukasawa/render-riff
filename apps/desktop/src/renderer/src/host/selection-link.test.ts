import { describe, expect, it } from 'vitest';
import type { EngineCommand } from './protocol';
import {
  createSelectionLink,
  MAX_SELECTION_IDS,
  offerSelectionLink,
  pickSelection,
  readSelectionIds,
  selectedEntityIds,
} from './selection-link';

/** TBR3a (decision 0031 D16): the editor's selection on the link, without the Scene view. */

describe('selection link', () => {
  it('sends on change and again on every new link; nothing while down; a refused send is retried', () => {
    const sent: EngineCommand[] = [];
    let up = true;
    const s = createSelectionLink((c) => {
      if (!up) return false;
      sent.push(c);
      return true;
    });
    expect(offerSelectionLink(s, ['a'], 1)).toBe(true);
    expect(offerSelectionLink(s, ['a'], 1)).toBe(false);
    expect(offerSelectionLink(s, ['a', 'b'], 1)).toBe(true);
    expect(offerSelectionLink(s, ['a', 'b'], null)).toBe(false);
    expect(offerSelectionLink(s, ['a', 'b'], 2)).toBe(true);
    up = false;
    expect(offerSelectionLink(s, [], 2)).toBe(false);
    up = true;
    expect(offerSelectionLink(s, [], 2)).toBe(true);
    expect(sent).toEqual([
      { type: 'editor.selection', selected: ['a'] },
      { type: 'editor.selection', selected: ['a', 'b'] },
      { type: 'editor.selection', selected: ['a', 'b'] },
      { type: 'editor.selection', selected: [] },
    ]);
  });

  it('only entity items are sent, in order', () => {
    expect(
      selectedEntityIds([
        { kind: 'entity', id: 'b' },
        { kind: 'light', id: 'x' },
        { kind: 'entity', id: 'a' },
      ]),
    ).toEqual(['b', 'a']);
  });

  it('the output checks the ids off the port and prefers the editor message', () => {
    expect(readSelectionIds(['a'])).toEqual(['a']);
    expect(readSelectionIds('a')).toBeNull();
    expect(readSelectionIds([1])).toBeNull();
    expect(readSelectionIds(Array.from({ length: MAX_SELECTION_IDS + 1 }, () => 'a'))).toBeNull();
    expect(pickSelection(['a'], ['b'])).toEqual(['a']);
    expect(pickSelection(null, ['b'])).toEqual(['b']);
    expect(pickSelection(null, null)).toBeNull();
  });
});
