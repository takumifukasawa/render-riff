/**
 * P404 Play / Stop (decision 0015 addendum Q106-Q112): the state machine, plain data. The EDITOR
 * owns it (it owns the scene document) and mirrors it to the output (`play.set`).
 *
 * - **Edit** (the app starts here): behaviours paused (Orbit, Follow, iPhone Camera driving;
 *   scripts / timelines later), actors at their authored pose; rendering, particles, live coding
 *   and the capture preview keep running; scene edits are saved.
 * - **Play** (`target` = where it is shown): `pie` = the editor's Game view tab (Play In Editor),
 *   `standalone` = the output window on its display. Starts from the app-start state (C403's
 *   restart path); behaviours run; scene edits are a temporary override discarded on Stop.
 * - **Restart** = Stop + Play (same target; from Edit it is Play).
 *
 * One world only (Q107): switching PIE -> Standalone while playing keeps the same simulation and
 * only shows the output window (no restart). `stepPlay` is pure: it returns the next state and the
 * effects the controller (play-controller.ts) runs, in order.
 */
export type PlayMode = 'edit' | 'play';
export type PlayTarget = 'pie' | 'standalone';

export type PlayState = {
  mode: PlayMode;
  /** Where the running world is shown (null in Edit). */
  target: PlayTarget | null;
};

export type PlayAction = 'toggle' | 'standalone' | 'stop' | 'restart';
/**
 * RV02: what may be asked for (`play.request`): the actions plus the absolute `play` (Edit ->
 * Play in the Game view tab; already playing: nothing). The output side sends absolute states
 * (decision 0013: latching actions send the requested state): a toggle there becomes `play` or
 * `stop` from the state it runs in, so a key and a MIDI edge at once give one Play, not Play then
 * Stop.
 */
export type PlayRequest = PlayAction | 'play';

/**
 * What the controller does for a step, in this order:
 * - `endPlay`: discard the override (store), output back to Edit (`play.set false`);
 * - `beginPlay`: override on (store), output restarts and plays (`play.set true`);
 * - `showGameTab`: bring the editor's Game view tab forward (PIE);
 * - `showOutput`: show the output window on its display (Standalone; main's placement).
 */
export type PlayEffect = 'endPlay' | 'beginPlay' | 'showGameTab' | 'showOutput';

export const EDIT_STATE: PlayState = { mode: 'edit', target: null };

export const isPlaying = (s: PlayState): boolean => s.mode === 'play';

const play = (target: PlayTarget): PlayState => ({ mode: 'play', target });
const showFor = (t: PlayTarget): PlayEffect => (t === 'pie' ? 'showGameTab' : 'showOutput');

export function stepPlay(
  s: PlayState,
  a: PlayRequest,
): { state: PlayState; effects: PlayEffect[] } {
  const playing = isPlaying(s);
  const target = s.target ?? 'pie';
  switch (a) {
    case 'play':
      return playing ? { state: s, effects: [] } : stepPlay(s, 'toggle');
    case 'toggle':
      return playing
        ? { state: EDIT_STATE, effects: ['endPlay'] }
        : { state: play('pie'), effects: ['beginPlay', 'showGameTab'] };
    case 'standalone':
      // already playing: the same world, now (also) in the output window
      return playing
        ? { state: play('standalone'), effects: ['showOutput'] }
        : { state: play('standalone'), effects: ['beginPlay', 'showOutput'] };
    case 'stop':
      return playing ? { state: EDIT_STATE, effects: ['endPlay'] } : { state: s, effects: [] };
    case 'restart':
      return playing
        ? { state: play(target), effects: ['endPlay', 'beginPlay'] }
        : { state: play('pie'), effects: ['beginPlay', showFor('pie')] };
  }
}

export const isPlayTarget = (v: unknown): v is PlayTarget => v === 'pie' || v === 'standalone';

export function isPlayAction(v: unknown): v is PlayAction {
  return v === 'toggle' || v === 'standalone' || v === 'stop' || v === 'restart';
}

export const isPlayRequest = (v: unknown): v is PlayRequest => v === 'play' || isPlayAction(v);

/** Header / palette wording. */
export function playLabel(s: PlayState): string {
  if (!isPlaying(s)) return 'Edit';
  return s.target === 'standalone' ? 'Playing (Standalone)' : 'Playing (Game view)';
}
