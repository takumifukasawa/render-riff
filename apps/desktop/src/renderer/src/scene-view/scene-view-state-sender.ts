/**
 * EDITOR window, Scene view tab (SV02a): sends the output the Scene view state only the editor
 * knows (scene-view-parts.ts `SceneViewEditorState`) as `sceneView.state`, only when it changed
 * since the last send on this link. The overlay offers the state on every redraw (every frame);
 * a new link (either window reloaded) sends it again. Only with the development flag on
 * (engine-gizmos-flag.ts): the output then computes the engine-drawn parts from it.
 *
 * Plain data + functions.
 */
import type { EngineCommand } from '../host/protocol';
import { sameSceneViewEditorState, type SceneViewEditorState } from './scene-view-parts';

export type SceneViewStateSender = {
  readonly send: (cmd: EngineCommand) => void;
  /** What this link was last told (null: nothing yet). */
  last: SceneViewEditorState | null;
  /** The link it was told on (scene-tab-client.ts `links`; null: none). */
  link: number | null;
  /** Messages sent (tests / hooks). */
  sent: number;
};

export function createSceneViewStateSender(
  send: (cmd: EngineCommand) => void,
): SceneViewStateSender {
  return { send, last: null, link: null, sent: 0 };
}

/**
 * The state now, on link `link` (null: unlinked, nothing is sent). Sent when it differs from the
 * last one sent on the same link. Returns true when it was sent.
 */
export function offerSceneViewStateSender(
  s: SceneViewStateSender,
  state: SceneViewEditorState,
  link: number | null,
): boolean {
  if (link === null) {
    s.last = null;
    s.link = null;
    return false;
  }
  if (s.link === link && s.last && sameSceneViewEditorState(s.last, state)) return false;
  const copy: SceneViewEditorState = {
    ...state,
    selected: state.selected.slice(),
    viewport: { ...state.viewport },
  };
  s.last = copy;
  s.link = link;
  s.sent++;
  s.send({ type: 'sceneView.state', state: copy });
  return true;
}
