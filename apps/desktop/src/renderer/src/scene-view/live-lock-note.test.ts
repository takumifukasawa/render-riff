// SV02f / C402: with the engine drawing the gizmo, the Live-lock note is editor UI text placed
// centred under the gizmo origin (where the deleted 2D overlay drew it).
import { describe, expect, it } from 'vitest';
import { LIVE_LOCK_NOTE_OFFSET_PX, liveLockNotePlacement } from './live-lock-note';

const o = { x: 100, y: 50 };

describe('liveLockNotePlacement (C402)', () => {
  it('locked: the note under the origin of whichever tool layout is shown', () => {
    const want = { text: 'Live: Shot drives the camera', x: 100, y: 50 + LIVE_LOCK_NOTE_OFFSET_PX };
    const locked = 'Live: Shot drives the camera';
    expect(
      liveLockNotePlacement({ locked, layout: { origin: o }, rotate: null, scale: null }),
    ).toEqual(want);
    expect(
      liveLockNotePlacement({ locked, layout: null, rotate: { origin: o }, scale: null }),
    ).toEqual(want);
    expect(
      liveLockNotePlacement({ locked, layout: null, rotate: null, scale: { origin: o } }),
    ).toEqual(want);
  });
  it('not locked, or no gizmo on screen: no note', () => {
    expect(
      liveLockNotePlacement({ locked: null, layout: { origin: o }, rotate: null, scale: null }),
    ).toBeNull();
    expect(
      liveLockNotePlacement({ locked: 'x', layout: null, rotate: null, scale: null }),
    ).toBeNull();
  });
});
