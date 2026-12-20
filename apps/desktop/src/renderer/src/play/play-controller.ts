/**
 * EDITOR window: runs the Play state machine (play-mode.ts) against the scene store and the
 * output (P404, decision 0015 Q110-Q112). Every Play / Stop / Restart / Standalone path ends
 * here: the header buttons, the commands (keys, palette), the output window's keys and MIDI
 * (event `play.request`). The output mirrors the state through `play.set`, sent again on every
 * new link (without a restart: the same Play, e.g. after an output reload).
 *
 * RV02: on a new link the editor first asks the output (`play.link`, play-boot.ts). An output
 * that plays while this editor is in Edit means this page reloaded / crashed during Play: the
 * editor adopts that Play (state, target, the override and runtime layer) instead of telling
 * the output to drop to Edit. An output in Edit while the editor plays (the output reloaded)
 * rejoins the editor's Play without a restart: it resumes its P403 live values (Q85).
 *
 * Plain data + functions (no class).
 */
import type { OverridePatch } from '@render-riff/scene';
import type { EngineCommand, PlayLinkState } from '../host/protocol';
import {
  adoptPlayEditorScene,
  beginPlayEditorScene,
  endPlayEditorScene,
  playingEditorScene,
  subscribeEditorScene,
  type EditorScene,
} from '../scene/scene-store';
import { keepFieldsOf } from '../scene/scene-keep';
import {
  EDIT_STATE,
  isPlaying,
  stepPlay,
  type PlayEffect,
  type PlayRequest,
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
  /**
   * SA07: the scripts' override patch as the output last reported it (`script.values`): the
   * effective value of a script-driven field marked "Keep after Stop" at Stop (null: none).
   */
  scriptPatch?: () => OverridePatch | null;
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
  /** RV02: the output's running Play to adopt when the store arrives (adopted before the scene). */
  adopt: PlayLinkState['scene'];
};

export function createPlayController(deps: PlayControllerDeps): PlayController {
  return {
    state: EDIT_STATE,
    deps,
    listeners: new Set(),
    watched: null,
    unwatch: () => {},
    running: false,
    adopt: null,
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
  // a Play that began before the scene arrived: the store joins it (RV02: an adopted Play takes
  // the output's override)
  if (isPlaying(c.state)) {
    const running = c.adopt;
    c.adopt = null;
    withRunning(c, () => adoptPlayEditorScene(store, running));
  }
}

function withRunning(c: PlayController, body: () => void): void {
  const was = c.running;
  c.running = true;
  try {
    body();
  } finally {
    c.running = was;
  }
}

/**
 * Run one action (header / command / `play.request`); returns the new state. PF02 C4:
 * `restartOutput: false` ends Play without the output's restart (a scene open: the snapshot of
 * the other scene, sent right after, restarts it once).
 */
export function runPlayController(
  c: PlayController,
  action: PlayRequest,
  opts: { restartOutput?: boolean } = {},
): PlayState {
  const { state, effects } = stepPlay(c.state, action);
  c.state = state;
  const store = c.deps.store();
  c.running = true;
  try {
    runEffects(c, effects, store, opts.restartOutput ?? true);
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
  restartOutput: boolean,
): void {
  // RV02: Restart (Stop + Play) sends ONE play.set: the output restarts once (C403: one frame)
  const restarting = effects.includes('endPlay') && effects.includes('beginPlay');
  for (const e of effects) {
    if (e === 'endPlay') {
      // SA07: the values marked "Keep after Stop" are written to the authored scene here (Restart
      // = Stop + Play: also on Restart)
      const kept = store
        ? endPlayEditorScene(store, { patch: c.deps.scriptPatch?.() ?? null })
        : null;
      if (kept && kept.skipped.length > 0)
        console.warn(
          `[scene] Keep after Stop: ${kept.skipped.length} value(s) not kept (the entity or component was added or removed in Play)`,
        );
      if (!restarting) c.deps.send({ type: 'play.set', playing: false, restart: restartOutput });
    } else if (e === 'beginPlay') {
      // the snapshot of the (still identical) scene goes first, then Play from the start
      if (store) beginPlayEditorScene(store);
      c.deps.send({ ...playSet(c, store), restart: true });
    } else if (e === 'showOutput') c.deps.showOutput();
    else c.deps.showGameTab();
  }
}

/** `play.set` of the current state (restart false): target + the authored scene while playing. */
function playSet(
  c: PlayController,
  store: EditorScene | null,
): EngineCommand & { type: 'play.set' } {
  if (!isPlaying(c.state)) return { type: 'play.set', playing: false, restart: false };
  const authored = store?.play ? { name: store.name, scene: store.play.authored } : null;
  return {
    type: 'play.set',
    playing: true,
    restart: false,
    target: c.state.target,
    ...(authored ? { authored } : {}),
  };
}

/**
 * RV02: the output's answer to `play.link` on a new link (null: no answer). An output that plays
 * while this editor is in Edit = this page reloaded / crashed during Play: adopt it (the state,
 * its target, the override + runtime layer into the store, now or when the scene arrives). No
 * effect runs: nothing is shown again, the output does not restart. Otherwise nothing changes.
 */
export function adoptLinkPlayController(c: PlayController, link: PlayLinkState | null): void {
  if (!link?.playing || isPlaying(c.state)) return;
  c.state = { mode: 'play', target: link.target ?? 'pie' };
  const store = c.deps.store();
  if (store) withRunning(c, () => adoptPlayEditorScene(store, link.scene));
  else c.adopt = link.scene;
  notify(c);
}

/**
 * A new link to the output (after `adoptLinkPlayController` and the scene snapshot): tell it the
 * current state, no restart (the same Play, or Edit).
 */
export function linkPlayController(c: PlayController): void {
  const store = c.deps.store();
  c.deps.send(playSet(c, store));
  // RV02: the output's keeps went with its reload (play.set clears them): send them again
  if (store && playingEditorScene(store) && store.keeps.length > 0)
    c.deps.send({ type: 'script.keep', fields: keepFieldsOf(store.keeps, store.doc.scene) });
}
