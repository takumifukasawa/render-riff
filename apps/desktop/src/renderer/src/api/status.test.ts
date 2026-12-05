import { describe, expect, it } from 'vitest';
import type { ConsoleLine } from '../console/console-log';
import { editorStatusPart } from './editor/status';
import { outputStatusPart } from './output/status';

const line = (level: ConsoleLine['level'], id: number): ConsoleLine => ({
  level,
  source: 'compile',
  message: 'm',
  id,
  time: 0,
});

describe('rr.status window parts (AI01)', () => {
  it('editor: scene, playing, Console error count', () => {
    expect(
      editorStatusPart({
        sceneName: () => 'main',
        play: () => ({ mode: 'play', target: 'pie' }),
        consoleLines: () => [line('error', 1), line('info', 2), line('error', 3)],
      }),
    ).toEqual({ scene: 'main', playing: true, errors: 2 });
    expect(
      editorStatusPart({
        sceneName: () => null,
        play: () => ({ mode: 'edit', target: null }),
        consoleLines: () => [],
      }),
    ).toEqual({ scene: null, playing: false, errors: 0 });
  });

  it('output: engine status (with its message), playing, panic', () => {
    expect(
      outputStatusPart({
        engine: () => ({ state: 'running' }),
        playing: () => false,
        panic: () => 'off',
        sceneSeq: () => 7,
      }),
    ).toEqual({ engine: { state: 'running' }, playing: false, panic: 'off', sceneSeq: 7 });
    expect(
      outputStatusPart({
        engine: () => ({ state: 'error', message: 'bad' }),
        playing: () => true,
        panic: () => 'blackout',
        sceneSeq: () => null,
      }).engine,
    ).toEqual({ state: 'error', message: 'bad' });
  });
});
