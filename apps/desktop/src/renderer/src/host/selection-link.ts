/**
 * TBR3a (decision 0031 D16): the editor's selection on the link to the output (`editor.selection`),
 * independent of the Scene view tab. The output computes the selected entities' effective values
 * (`script.values` `effective`) from it, so the inspector shows timeline-held values with the
 * Scene view closed.
 *
 * Editor side: `offerSelectionLink` sends the entity ids when they changed since the last send on
 * this link, and again on every new link (either window reloaded); a refused send (the client is
 * down) is not marked sent. Output side: `readSelectionIds` checks the message off the port.
 * Plain data + functions, imported by both windows; selection/selection-link-boot.ts wires the
 * editor page's selection and link.
 */
import type { EngineCommand } from './protocol';

/** At most this many ids are taken (a selection is a handful; a flood is refused). */
export const MAX_SELECTION_IDS = 10_000;

export type SelectionLink = {
  readonly send: (cmd: EngineCommand) => boolean | void;
  /** The ids last sent on `link` (null: nothing yet / the link went down). */
  last: readonly string[] | null;
  link: number | null;
  sent: number;
};

export function createSelectionLink(send: (cmd: EngineCommand) => boolean | void): SelectionLink {
  return { send, last: null, link: null, sent: 0 };
}

const same = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * The selected entity ids now, on link `link` (null: down, nothing is sent). Returns true when a
 * message was sent.
 */
export function offerSelectionLink(
  s: SelectionLink,
  ids: readonly string[],
  link: number | null,
): boolean {
  if (link === null) {
    s.last = null;
    s.link = null;
    return false;
  }
  if (s.link === link && s.last && same(s.last, ids)) return false;
  const selected = ids.slice();
  if (s.send({ type: 'editor.selection', selected }) === false) {
    s.last = null;
    s.link = null;
    return false;
  }
  s.last = selected;
  s.link = link;
  s.sent++;
  return true;
}

/** `editor.selection`'s ids off the port (untrusted): a list of strings, else null. */
export function readSelectionIds(v: unknown): string[] | null {
  if (!Array.isArray(v) || v.length > MAX_SELECTION_IDS) return null;
  return v.every((x) => typeof x === 'string') ? (v as string[]).slice() : null;
}

/** The entity ids of the editor's selection, in order. */
export const selectedEntityIds = (items: readonly { kind: string; id: string }[]): string[] =>
  items.filter((x) => x.kind === 'entity').map((x) => x.id);

/**
 * Output side: the selection the effective values are for: the editor's own message once one came
 * (Scene view tab or not), else the Scene view state's `selected` (an editor from before TBR3a).
 */
export const pickSelection = (
  editor: readonly string[] | null,
  sceneView: readonly string[] | null,
): readonly string[] | null => editor ?? sceneView;
