import { describe, expect, it, vi } from 'vitest';
import { createPlayController, runPlayController } from './play-controller';
import { clearScriptCachesOnPlayEnd } from './script-caches';

describe('script caches end with Play (RV02)', () => {
  it('clears when Play ends and when the output link goes down', () => {
    const c = createPlayController({
      store: () => null,
      send: () => {},
      showOutput: () => {},
      showGameTab: () => {},
    });
    let link: ((up: boolean) => void) | null = null;
    const clear = vi.fn();
    clearScriptCachesOnPlayEnd(
      c,
      (cb) => {
        link = cb;
        return () => {};
      },
      clear,
    );
    runPlayController(c, 'toggle'); // Play
    expect(clear).not.toHaveBeenCalled();
    runPlayController(c, 'toggle'); // Stop
    expect(clear).toHaveBeenCalledTimes(1);
    link!(true);
    expect(clear).toHaveBeenCalledTimes(1);
    link!(false);
    expect(clear).toHaveBeenCalledTimes(2);
  });
});
