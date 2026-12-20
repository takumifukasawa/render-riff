/**
 * EDITOR window, Scene view tab (RF03): which document the overlay (gizmo handle, selection box,
 * icons, helpers) is drawn from. The picture on screen is the output's last frame, rendered from
 * the document as of the editor batch `docSeq` it carries; the editor's own document is newer by a
 * frame or two while editing. Drawing the overlay from the frame's document keeps the handle on
 * the object it is on. SA04b: in Play the frame also carries the scripts' override patch it was
 * rendered with; `playDocOf` applies it (the effective pose: gizmo, icons, picking). TBR2 (decision
 * 0031 D16): in Play and Edit Preview the frame also carries the selected entities'
 * timeline-held values (`effective.held`); `playDocOf` lays them on top, so the gizmo sits on the
 * pose the picture shows; `shownEntityOf` does the same for the inspector (`script.values`).
 * Plain data + functions.
 */
import {
  effective,
  effectiveEntity,
  type Entity,
  type OverridePatch,
  type Scene,
} from '@render-riff/scene';
import type { ScriptValuesEvent } from '../host/protocol';
import { docAtSeqSceneSync, type SceneSync } from '../scene/scene-sync';

export type DocPair = { scene: Scene; runtime: Scene };

const has = (d: DocPair, id: string) =>
  d.scene.entities.some((e) => e.id === id) || d.runtime.entities.some((e) => e.id === id);

/**
 * The document the frame with `docSeq` was rendered from, else `current`: no sync / no seq (an
 * older output, no frame yet), a batch no longer kept, or the selected entity `selected` does not
 * exist there yet (just added: its handle must not wait for the first frame that has it).
 */
export function shownDocOf(
  current: DocPair,
  sync: SceneSync | null | undefined,
  docSeq: number | null | undefined,
  selected: string | null,
): DocPair {
  const at = sync ? docAtSeqSceneSync(sync, docSeq) : null;
  if (!at) return current;
  if (selected !== null && !has(at, selected)) return current;
  return at;
}

/**
 * SA04b (decision 0023): `doc` as the picture shows it in Play: the frame's override patch applied
 * to the authored layer (`effective`). TBR2: then the frame's timeline-held values of the
 * selection (`held`, Play and Edit Preview: the output sends them only while the timeline
 * evaluates). `doc` itself when neither applies.
 */
export function playDocOf(
  doc: DocPair,
  playing: boolean,
  overrides: OverridePatch | undefined,
  held?: OverridePatch,
): DocPair {
  // RR3 (perf L4): a redraw with nothing new (same document, same frame's patches) is the same
  // answer: the scene's entity list is not copied again
  const m = lastPlayDoc;
  if (
    m &&
    m.doc === doc &&
    m.scene === doc.scene &&
    m.runtime === doc.runtime &&
    m.playing === playing &&
    m.overrides === overrides &&
    m.held === held
  )
    return m.out;
  const out = playDocUncached(doc, playing, overrides, held);
  lastPlayDoc = { doc, scene: doc.scene, runtime: doc.runtime, playing, overrides, held, out };
  return out;
}

let lastPlayDoc: {
  doc: DocPair;
  scene: Scene;
  runtime: Scene;
  playing: boolean;
  overrides: OverridePatch | undefined;
  held: OverridePatch | undefined;
  out: DocPair;
} | null = null;

function playDocUncached(
  doc: DocPair,
  playing: boolean,
  overrides: OverridePatch | undefined,
  held: OverridePatch | undefined,
): DocPair {
  let scene = playing && overrides ? effective(doc.scene, overrides) : doc.scene;
  if (held) scene = effective(scene, held);
  return scene === doc.scene ? doc : { scene, runtime: doc.runtime };
}

/**
 * TBR2 (0031 D16): `entity` as the output last reported it (`script.values`): the scripts' patch,
 * then the selection's timeline-held values on top. `entity` itself when neither has it.
 */
export function shownEntityOf(entity: Entity, values: ScriptValuesEvent | null): Entity {
  if (!values) return entity;
  const withPatch = effectiveEntity(entity, values.patch);
  const held = values.effective?.held;
  return held ? effectiveEntity(withPatch, held) : withPatch;
}
