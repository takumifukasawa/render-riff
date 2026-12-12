import { describe, expect, it } from 'vitest';
import type { EngineContext } from './context';
import { createPlay, type PlayDeps } from './play';

/** `play.set` over fakes: the order of what it calls. */
function setup() {
  const log: string[] = [];
  const commands = new Map<string, (c: Record<string, unknown>) => void>();
  const ctx = {
    endpoint: {
      onCommand: (type: string, h: (c: Record<string, unknown>) => void) =>
        void commands.set(type, h),
      handle: () => {},
      emit: () => {},
    },
    playing: false,
    editorLinked: true,
    editorLinks: 1,
    authoredMirror: null,
    playTarget: null,
    sceneMirror: { name: 'main', scene: { version: 7, entities: [] }, source: 'editor' },
  };
  const deps: PlayDeps = {
    scripts: {
      setPlaying: (p: boolean) => void log.push(`scripts ${p}`),
      setKeep: () => {},
    } as unknown as PlayDeps['scripts'],
    scriptProject: null,
    restart: (from) => void log.push(`restart ${from} (playing ${String(ctx.playing)})`),
    followPlaying: () => void log.push(`follow (playing ${String(ctx.playing)})`),
  };
  createPlay(ctx as unknown as EngineContext, deps);
  const playSet = (c: Record<string, unknown>) => commands.get('play.set')!(c);
  return { log, playSet };
}

describe('RA1: play.set makes the timeline follow at once (A2 review F5)', () => {
  it('Play / Stop: the timeline follows after the scripts, before the restart', () => {
    const t = setup();
    t.playSet({ playing: true, restart: true });
    expect(t.log).toEqual(['scripts true', 'follow (playing true)', 'restart play (playing true)']);
    t.log.length = 0;
    t.playSet({ playing: false, restart: false });
    expect(t.log).toEqual(['scripts false', 'follow (playing false)']);
  });
});
