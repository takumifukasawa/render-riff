/**
 * P404 commands (decision 0015 Q110): `play.toggle` (Mod+P), `play.standalone` (Mod+Alt+P),
 * `play.stop` and `scene.restart` (Mod+Alt+R, Restart = Stop + Play). The EDITOR runs them through
 * its Play controller (it owns the state); the OUTPUT window (keys while it has focus) sends
 * `play.request` / `scene.restart` to its engine service, which passes them on to the editor.
 * MIDI triggers: `play.*` / `scene.restart` (host/play-triggers.ts, host/scene-restart.ts).
 */
import { useSyncExternalStore } from 'react';
import { useCommand } from '../commands/window-commands';
import { getEngineClient } from '../host/engine-client';
import { SCENE_RESTART_DESCRIPTION } from '../ui/restart-commands';
import { runPlayController, subscribePlayController } from './play-controller';
import { getPlayController } from './play-boot';
import { isPlaying, type PlayAction, type PlayState } from './play-mode';

export const PLAY_COMMANDS = {
  toggle: 'play.toggle',
  standalone: 'play.standalone',
  stop: 'play.stop',
  restart: 'scene.restart',
} as const satisfies Record<PlayAction, string>;

export const PLAY_TITLES: Record<PlayAction, string> = {
  toggle: 'Play / Stop (Play shows the running world in the Game view tab)',
  standalone: 'Play Standalone (show the running world in the output window)',
  stop: 'Stop (back to Edit: the changes made while playing are discarded)',
  restart: `Restart = Stop + Play (${SCENE_RESTART_DESCRIPTION})`,
};

/** Header labels (text, not colour only). */
export const PLAY_LABELS = {
  play: '▶ Play',
  standalone: 'Standalone',
  stop: '■ Stop',
  restart: '⟲ Restart',
} as const;

/** React: the editor's Play state. */
export function usePlayState(): PlayState {
  const c = getPlayController();
  return useSyncExternalStore(
    (cb) => subscribePlayController(c, cb),
    () => c.state,
  );
}

/** EDITOR: the four commands, through the Play controller. */
export function usePlayCommands(): void {
  const c = getPlayController();
  const run = (a: PlayAction) => () => void runPlayController(c, a);
  // literal ids: keymap.test.ts finds each keyed command's registration
  useCommand('play.toggle', PLAY_TITLES.toggle, run('toggle'));
  useCommand('play.standalone', PLAY_TITLES.standalone, run('standalone'));
  useCommand('play.stop', PLAY_TITLES.stop, run('stop'), () => isPlaying(c.state));
  useCommand('scene.restart', PLAY_TITLES.restart, run('restart'));
}

/** OUTPUT window: the same commands, passed on to the editor (`scene.restart` as before). */
export function useOutputPlayCommands(): void {
  const send = (a: PlayAction) => () =>
    void getEngineClient().send(
      a === 'restart' ? { type: 'scene.restart' } : { type: 'play.request', action: a },
    );
  useCommand('play.toggle', PLAY_TITLES.toggle, send('toggle'));
  useCommand('play.standalone', PLAY_TITLES.standalone, send('standalone'));
  useCommand('play.stop', PLAY_TITLES.stop, send('stop'));
  useCommand('scene.restart', PLAY_TITLES.restart, send('restart'));
}
