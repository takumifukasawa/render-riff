/**
 * EDITOR window: the page's Play controller (P404), wired to the output link, the scene store,
 * main's output window (Play Standalone) and the Game view tab (PIE). "Start in Play Standalone"
 * (play settings, persisted by main) runs Play Standalone once the scene is loaded. Test builds
 * expose `window.__renderRiffPlay` (state, run, settings) for the e2e.
 *
 * RV02 link order: on every new link the editor first asks the output (`play.link`), adopts a
 * Play the output runs (this page reloaded / crashed while playing), and only then links the
 * scene sync (`onPlayLink`: the snapshot) and sends `play.set` (after the snapshot). "Start in
 * Play Standalone" runs only when this is the app's first editor link (the output had none
 * before) and the output is not already playing: an editor reload never restarts the show.
 */
import { PANEL_IDS } from '../../../shared/panels';
import type { PlaySettings } from '../../../shared/play-settings';
import { execCommand } from '../commands/registry';
import { getWindowCommands } from '../commands/window-commands';
import { onEngineLink } from '../host/editor-boot';
import {
  clearLatestEvents,
  clearScriptCachesKeepTimeline,
  getEngineClient,
  latestEvent,
} from '../host/engine-client';
import type { PlayLinkState } from '../host/protocol';
import { getEditorScene, onEditorSceneReady } from '../scene/scene-boot';
import type { EditorScene } from '../scene/scene-store';
import {
  adoptLinkPlayController,
  createPlayController,
  linkPlayController,
  runPlayController,
  watchStorePlayController,
  type PlayController,
} from './play-controller';
import { isPlayRequest, type PlayAction, type PlayState } from './play-mode';
import { clearScriptCachesOnPlayEnd } from './script-caches';
import { addScriptError, clearScriptErrors, getScriptErrors } from '../scripts/script-errors';

const TEST_HOOKS =
  import.meta.env.VITE_RENDER_RIFF_TEST_HOOKS === '1' ||
  import.meta.env.VITE_RENDER_RIFF_SELFTEST === '1';

export type PlayTestHook = {
  state(): PlayState;
  run(action: PlayAction): PlayState;
  settings(): Promise<PlaySettings | null>;
};

declare global {
  interface Window {
    __renderRiffPlay?: PlayTestHook;
  }
}

let controller: PlayController | null = null;

/** The page's controller (a detached one before `bootPlay`, e.g. in component tests). */
export function getPlayController(): PlayController {
  controller ??= createPlayController({
    store: () => getEditorScene()?.store ?? null,
    send: (cmd) => {
      // RV02: a Play / Restart starts a new run: its script exceptions start empty
      if (cmd.type === 'play.set' && cmd.playing && cmd.restart)
        clearScriptErrors(getScriptErrors());
      void getEngineClient().send(cmd);
    },
    scriptPatch: () => latestEvent('script.values')?.patch ?? null,
    showOutput: () => void window.api?.placement?.show?.().catch(() => {}),
    showGameTab: () =>
      void execCommand(getWindowCommands(), 'panel.show', {
        id: PANEL_IDS.gameView,
        keepLayout: true, // Play in Show stays in Show (the output / Show deck show the picture)
      }),
  });
  return controller;
}

/** Run once the page's scene is loaded (now when it is). */
const whenScene = (cb: () => void) => {
  if (getEditorScene()) cb();
  else onEditorSceneReady(cb);
};

/** How long a new link waits for the output's `play.link` answer before linking without it. */
export const PLAY_LINK_TIMEOUT_MS = 3000;

let playLinked = false;
const playLinkListeners = new Set<(up: boolean) => void>();

/**
 * RV02: like `onEngineLink`, but a new link is reported only after the Play handshake (the scene
 * sync links here: its snapshot carries an adopted Play override). Down is reported at once.
 */
export function onPlayLink(cb: (up: boolean) => void): () => void {
  playLinkListeners.add(cb);
  if (playLinked) cb(true);
  return () => void playLinkListeners.delete(cb);
}

function setPlayLinked(up: boolean): void {
  playLinked = up;
  for (const l of [...playLinkListeners]) l(up);
}

/** RV02: scene-boot's `prepare`: the controller follows the store before its first link. */
export function preparePlayStore(store: EditorScene): void {
  watchStorePlayController(getPlayController(), store);
}

const askLink = (): Promise<PlayLinkState | null> =>
  new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), PLAY_LINK_TIMEOUT_MS);
    getEngineClient()
      .request('play.link', {})
      .then(
        (r) => resolve(r),
        () => resolve(null), // an output without the handler / link reset: link as before
      )
      .finally(() => clearTimeout(t));
  });

export function bootPlay(): void {
  const c = getPlayController();
  // output side asks (its window's keys, MIDI triggers): the editor owns the state
  getEngineClient().on('play.request', (e) => {
    if (isPlayRequest(e.action)) runPlayController(c, e.action);
  });
  // RV02 (0022 E): the run's script exceptions for diagnostics.get (stage Script)
  getEngineClient().on('script.error', (e) => addScriptError(getScriptErrors(), e));
  let linkGen = 0;
  let firstLink: ((l: PlayLinkState | null) => void) | null = null;
  const firstAnswer = new Promise<PlayLinkState | null>((r) => (firstLink = r));
  onEngineLink((up) => {
    const gen = ++linkGen;
    if (!up) {
      setPlayLinked(false);
      return;
    }
    void askLink().then((link) => {
      if (gen !== linkGen) return; // a newer link (or down) took over
      adoptLinkPlayController(c, link);
      firstLink?.(link);
      firstLink = null;
      setPlayLinked(true); // the scene sync's snapshot first ...
      linkPlayController(c); // ... then the Play state
    });
  });
  whenScene(() => {
    const s = getEditorScene();
    if (s) watchStorePlayController(c, s.store);
  });
  // RV02: the script caches belong to one Play (and one output)
  // TL11: the timeline layer's held fields outlive Play (Edit Preview) while the output is there
  clearScriptCachesOnPlayEnd(c, onEngineLink, (linkDown) =>
    linkDown
      ? clearLatestEvents(['script.overrides', 'script.values'])
      : clearScriptCachesKeepTimeline(),
  );
  // a show machine: start in Play Standalone (the app's first editor link only)
  void window.api?.playSettings
    ?.get()
    .then(async (s) => {
      if (!s.startStandalone) return;
      const link = await firstAnswer;
      if (link?.relinked || link?.playing) return;
      whenScene(() => void runPlayController(c, 'standalone'));
    })
    .catch(() => {});
  if (TEST_HOOKS)
    window.__renderRiffPlay = {
      state: () => ({ ...c.state }),
      run: (a) => ({ ...runPlayController(c, a) }),
      settings: () => window.api?.playSettings?.get() ?? Promise.resolve(null),
    };
}
