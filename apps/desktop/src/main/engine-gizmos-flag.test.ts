// SV02 development flag: RENDER_RIFF_ENGINE_GIZMOS=1 (unpackaged only) adds `engineGizmos=1` to
// the page query (renderer/src/scene-view/engine-gizmos-flag.test.ts: the page reads it).
import { describe, expect, it } from 'vitest';
import { engineGizmosQuery } from './engine-gizmos-flag';

describe('engine gizmos flag (SV02)', () => {
  it('on only with the env set to 1 in an unpackaged app', () => {
    expect(engineGizmosQuery({ RENDER_RIFF_ENGINE_GIZMOS: '1' }, false)).toEqual({
      engineGizmos: '1',
    });
    expect(engineGizmosQuery({ RENDER_RIFF_ENGINE_GIZMOS: '1' }, true)).toEqual({});
    expect(engineGizmosQuery({ RENDER_RIFF_ENGINE_GIZMOS: '0' }, false)).toEqual({});
    expect(engineGizmosQuery({}, false)).toEqual({});
  });
});
