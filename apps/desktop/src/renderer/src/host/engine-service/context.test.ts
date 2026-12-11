import { describe, expect, it } from 'vitest';
import type { Engine } from '../../engine/engine';
import type { EngineEndpoint } from '../transport';
import { createEngineContext, MIDI_SLOTS, type EngineContextOptions } from './context';

const base: EngineContextOptions = {
  endpoint: {} as EngineEndpoint,
  engine: {} as Engine,
  stage3Open: false,
  captureDebugOpen: false,
  session: false,
  lastGood: false,
};

describe('createEngineContext (TS05a)', () => {
  it('waits for the last-good read and the session load only when they exist', () => {
    const none = createEngineContext(base);
    expect(none.sceneStageDone).toBe(true);
    expect(none.lastGoodRead).toBe(true);
    expect(none.sessionLoaded).toEqual({});

    const both = createEngineContext({ ...base, session: true, lastGood: true });
    expect(both.sceneStageDone).toBe(false);
    expect(both.lastGoodRead).toBe(false);
    expect(both.sessionLoaded).toBeNull();
  });

  it('starts in Edit with an empty mirror, the saved revision on it, and the given views', () => {
    const ctx = createEngineContext({ ...base, stage3Open: true, captureDebugOpen: true });
    expect(ctx.playing).toBe(false);
    expect(ctx.sceneMirror.source).toBe('none');
    expect(ctx.savedSceneRevision).toBe(ctx.sceneMirror.revision);
    expect(ctx.stage3Open).toBe(true);
    expect(ctx.captureDebugOpen).toBe(true);
    expect(ctx.midi).toHaveLength(MIDI_SLOTS);
    expect(ctx.restore).toEqual({ state: 'none', skipped: [], baseFrame: null });
  });

  it('gives each service its own state', () => {
    const a = createEngineContext(base);
    const b = createEngineContext(base);
    a.applied.set('x', 'y');
    a.sceneSettings.post = !a.sceneSettings.post;
    expect(b.applied.size).toBe(0);
    expect(b.sceneSettings).not.toEqual(a.sceneSettings);
  });
});
