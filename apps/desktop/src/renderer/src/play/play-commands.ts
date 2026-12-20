/**
 * P404 commands (decision 0015 Q110): `play.toggle` (Mod+P), `play.standalone` (Mod+Alt+P),
 * `play.stop` and `scene.restart` (Mod+Alt+R, Restart = Stop + Play). The EDITOR runs them through
 * its Play controller (it owns the state); the OUTPUT window (keys while it has focus) sends
 * `play.request` / `scene.restart` to its engine service, which passes them on to the editor.
 * MIDI triggers: `play.*` / `scene.restart` (host/play-triggers.ts, host/scene-restart.ts).
 *
 * AI02: registered at window level (editor-main.tsx / output-main.tsx) for the page's life.
 * `play.standalone` shows the output window: effect `output` (refused from the external API).
 */
import { useSyncExternalStore } from 'react';
import { registerCommands, type Command, type CommandRegistry } from '../commands/registry';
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

/** The four commands with `run(action)` behind them (literal ids: keymap.test.ts finds them). */
function playCommands(
  run: (a: PlayAction) => () => unknown,
  stopEnabled?: () => boolean,
): Command[] {
  return [
    { id: 'play.toggle', title: PLAY_TITLES.toggle, run: run('toggle') },
    {
      id: 'play.standalone',
      title: PLAY_TITLES.standalone,
      run: run('standalone'),
      effects: ['output'],
    },
    {
      id: 'play.stop',
      title: PLAY_TITLES.stop,
      run: run('stop'),
      ...(stopEnabled ? { enabled: stopEnabled, disabledReason: 'Not playing' } : {}),
    },
    { id: 'scene.restart', title: PLAY_TITLES.restart, run: run('restart') },
  ];
}

/** EDITOR: the four commands, through the Play controller. Returns the unregister function. */
export function registerPlayCommands(reg: CommandRegistry): () => void {
  const c = getPlayController();
  return registerCommands(
    reg,
    playCommands(
      (a) => () => ({ playing: isPlaying(runPlayController(c, a)) }),
      () => isPlaying(c.state),
    ),
  );
}

/** OUTPUT window: the same commands, passed on to the editor (`scene.restart` as before). */
export function registerOutputPlayCommands(reg: CommandRegistry): () => void {
  return registerCommands(
    reg,
    playCommands((a) => () => {
      getEngineClient().send(
        a === 'restart' ? { type: 'scene.restart' } : { type: 'play.request', action: a },
      );
    }),
  );
}
