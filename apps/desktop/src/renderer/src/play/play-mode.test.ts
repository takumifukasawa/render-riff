import { describe, expect, it } from 'vitest';
import {
  EDIT_STATE,
  isPlayAction,
  isPlayRequest,
  isPlaying,
  playLabel,
  stepPlay,
  type PlayState,
} from './play-mode';

const pie: PlayState = { mode: 'play', target: 'pie' };
const standalone: PlayState = { mode: 'play', target: 'standalone' };

describe('Play / Stop state machine (P404)', () => {
  it('the app starts in Edit', () => {
    expect(isPlaying(EDIT_STATE)).toBe(false);
    expect(EDIT_STATE.target).toBeNull();
  });

  it('toggle: Edit -> Play in the Game view tab -> Edit', () => {
    const a = stepPlay(EDIT_STATE, 'toggle');
    expect(a.state).toEqual(pie);
    expect(a.effects).toEqual(['beginPlay', 'showGameTab']);
    const b = stepPlay(a.state, 'toggle');
    expect(b.state).toEqual(EDIT_STATE);
    expect(b.effects).toEqual(['endPlay']);
    expect(stepPlay(standalone, 'toggle').effects).toEqual(['endPlay']);
  });

  it('standalone: from Edit starts Play in the output window; from PIE only shows it (one world)', () => {
    expect(stepPlay(EDIT_STATE, 'standalone')).toEqual({
      state: standalone,
      effects: ['beginPlay', 'showOutput'],
    });
    expect(stepPlay(pie, 'standalone')).toEqual({ state: standalone, effects: ['showOutput'] });
    expect(stepPlay(standalone, 'standalone').effects).toEqual(['showOutput']);
  });

  it('stop: Play -> Edit; nothing in Edit', () => {
    expect(stepPlay(pie, 'stop')).toEqual({ state: EDIT_STATE, effects: ['endPlay'] });
    expect(stepPlay(standalone, 'stop')).toEqual({ state: EDIT_STATE, effects: ['endPlay'] });
    expect(stepPlay(EDIT_STATE, 'stop')).toEqual({ state: EDIT_STATE, effects: [] });
  });

  it('restart = Stop + Play (same target); from Edit it is Play', () => {
    expect(stepPlay(pie, 'restart')).toEqual({ state: pie, effects: ['endPlay', 'beginPlay'] });
    expect(stepPlay(standalone, 'restart')).toEqual({
      state: standalone,
      effects: ['endPlay', 'beginPlay'],
    });
    expect(stepPlay(EDIT_STATE, 'restart')).toEqual({
      state: pie,
      effects: ['beginPlay', 'showGameTab'],
    });
  });

  it('actions off the port are checked; labels', () => {
    expect(['toggle', 'standalone', 'stop', 'restart'].every(isPlayAction)).toBe(true);
    expect(isPlayAction('pause')).toBe(false);
    expect(isPlayAction(null)).toBe(false);
    expect(playLabel(EDIT_STATE)).toBe('Edit');
    expect(playLabel(pie)).toBe('Playing (Game view)');
    expect(playLabel(standalone)).toBe('Playing (Standalone)');
  });

  it('RV02: play is absolute (a second request while playing does nothing)', () => {
    expect(stepPlay(EDIT_STATE, 'play')).toEqual({
      state: pie,
      effects: ['beginPlay', 'showGameTab'],
    });
    expect(stepPlay(pie, 'play')).toEqual({ state: pie, effects: [] });
    expect(stepPlay(standalone, 'play')).toEqual({ state: standalone, effects: [] });
    expect(isPlayRequest('play')).toBe(true);
    expect(isPlayRequest('toggle')).toBe(true);
    expect(isPlayRequest('bogus')).toBe(false);
    expect(isPlayAction('play')).toBe(false);
  });
});
