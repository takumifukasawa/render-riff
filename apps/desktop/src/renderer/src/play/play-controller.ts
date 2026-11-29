/**
 * EDITOR window: runs the Play state machine (play-mode.ts) against the scene store and the
 * output (P404, decision 0015 Q110-Q112). Every Play / Stop / Restart / Standalone path ends
 * here: the header buttons, the commands (keys, palette), the output window's keys and MIDI
 * (event `play.request`). The output mirrors the state through `play.set`, sent again on every
 * new link (without a restart: the same Play, e.g. after an output reload).
 *
 * Plain data + functions (no class).
 */
import type { EngineCommand } from '../host/protocol';
import {
  beginPlayEditorScene,
  endPlayEditorScene,
  subscribeEditorScene,
  type EditorScene,
} from '../scene/scene-store';
import {
  EDIT_STATE,
  isPlaying,
  stepPlay,
  type PlayAction,
  type PlayEffect,
  type PlayState,
} from './play-mode';

export type PlayControllerDeps = {
  /** The page's scene store (null until it is loaded: Play then only reaches the output). */
  store: () => EditorScene | null;
  send: (cmd: EngineCommand) => void;
  /** Show the output window on its display (main's placement). */
  showOutput: () => void;
  /** Bring the Game view tab forward. */
  showGameTab: () => void;
};

export type PlayController = {
  state: PlayState;
  readonly deps: PlayControllerDeps;
  readonly listeners: Set<() => void>;
  /** The store we follow (a scene load while playing ends Play there: we follow it). */
  watched: EditorScene | null;
  unwatch: () => void;
  /** Our own store calls are running (their `play` changes are not someone else's). */
  running: boolean;
};

export function createPlayController(deps: PlayControllerDeps): PlayController {
  return {
    state: EDIT_STATE,
    deps,
    listeners: new Set(),
    watched: null,
    unwatch: () => {},
    running: false,
  };
}

function notify(c: PlayController): void {
  for (const l of [...c.listeners]) l();
}

export function subscribePlayController(c: PlayController, cb: () => void): () => void {
  c.listeners.add(cb);
  return () => void c.listeners.delete(cb);
}

/**
 * Follow `store`: Play / Stop by anyone else (a scene load while playing) brings the controller
 * and the output to Edit too. Called once the page's scene is loaded.
 */
export function watchStorePlayController(c: PlayController, store: EditorScene): void {
  if (c.watched === store) return;
  c.unwatch();
  c.watched = store;
  c.unwatch = subscribeEditorScene(store, (ch) => {
    if (c.running || ch.kind !== 'play' || ch.playing || !isPlaying(c.state)) return;
    c.state = EDIT_STATE;
    c.deps.send({ type: 'play.set', playing: false, restart: true });
    notify(c);
  });
  // a Play that began before the scene arrived: the store joins it
  if (isPlaying(c.state)) beginPlayEditorScene(store);
}

/** Run one action (header / command / `play.request`); returns the new state. */
export function runPlayController(c: PlayController, action: PlayAction): PlayState {
  const { state, effects } = stepPlay(c.state, action);
  c.state = state;
  const store = c.deps.store();
  c.running = true;
  try {
    runEffects(c, effects, store);
  } finally {
    c.running = false;
  }
  notify(c);
  return c.state;
}

function runEffects(
  c: PlayController,
  effects: readonly PlayEffect[],
  store: EditorScene | null,
): void {
  for (const e of effects) {
    if (e === 'endPlay') {
      if (store) endPlayEditorScene(store);
      c.deps.send({ type: 'play.set', playing: false, restart: true });
    } else if (e === 'beginPlay') {
      // the snapshot of the (still identical) scene goes first, then Play from the start
      if (store) beginPlayEditorScene(store);
      c.deps.send({ type: 'play.set', playing: true, restart: true });
    } else if (e === 'showOutput') c.deps.showOutput();
    else c.deps.showGameTab();
  }
}

/** A new link to the output: it starts in Edit, so tell it the current state (no restart). */
export function linkPlayController(c: PlayController): void {
  c.deps.send({ type: 'play.set', playing: isPlaying(c.state), restart: false });
}
