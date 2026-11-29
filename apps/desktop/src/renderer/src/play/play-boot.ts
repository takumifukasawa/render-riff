/**
 * EDITOR window: the page's Play controller (P404), wired to the output link, the scene store,
 * main's output window (Play Standalone) and the Game view tab (PIE). "Start in Play Standalone"
 * (play settings, persisted by main) runs Play Standalone once the scene is loaded. Test builds
 * expose `window.__renderRiffPlay` (state, run, settings) for the e2e.
 */
import { PANEL_IDS } from '../../../shared/panels';
import type { PlaySettings } from '../../../shared/play-settings';
import { execCommand } from '../commands/registry';
import { getWindowCommands } from '../commands/window-commands';
import { onEngineLink } from '../host/editor-boot';
import { getEngineClient } from '../host/engine-client';
import { getEditorScene, onEditorSceneReady } from '../scene/scene-boot';
import {
  createPlayController,
  linkPlayController,
  runPlayController,
  watchStorePlayController,
  type PlayController,
} from './play-controller';
import { isPlayAction, type PlayAction, type PlayState } from './play-mode';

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
    send: (cmd) => void getEngineClient().send(cmd),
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

export function bootPlay(): void {
  const c = getPlayController();
  // output side asks (its window's keys, MIDI triggers): the editor owns the state
  getEngineClient().on('play.request', (e) => {
    if (isPlayAction(e.action)) runPlayController(c, e.action);
  });
  onEngineLink((up) => {
    if (up) linkPlayController(c);
  });
  whenScene(() => {
    const s = getEditorScene();
    if (s) watchStorePlayController(c, s.store);
  });
  // a show machine: start in Play Standalone
  void window.api?.playSettings
    ?.get()
    .then((s) => {
      if (s.startStandalone) whenScene(() => void runPlayController(c, 'standalone'));
    })
    .catch(() => {});
  if (TEST_HOOKS)
    window.__renderRiffPlay = {
      state: () => ({ ...c.state }),
      run: (a) => ({ ...runPlayController(c, a) }),
      settings: () => window.api?.playSettings?.get() ?? Promise.resolve(null),
    };
}
