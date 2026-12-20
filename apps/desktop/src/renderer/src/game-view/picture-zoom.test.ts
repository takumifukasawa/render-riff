import { describe, expect, it } from 'vitest';
import { clientToFrame } from '../scene-view/picture-fit';
import { clampPan, isPanDrag, mapDragToPicture, zoomPicture } from './picture-zoom';

describe('Game view picture zoom (GV01)', () => {
  it('fit = contained and centred; pan is ignored', () => {
    const { rect, pan } = zoomPicture(800, 600, 1920, 1080, 0, { x: 50, y: 50 });
    expect(rect).toEqual({ left: 0, top: 75, width: 800, height: 450 });
    expect(pan).toEqual({ x: 0, y: 0 });
  });

  it('2x shows half the area around the centre; input maps through the zoomed rect', () => {
    const { rect } = zoomPicture(800, 450, 1920, 1080, 2, { x: 0, y: 0 });
    expect(rect).toEqual({ left: -400, top: -225, width: 1600, height: 900 });
    // the tab's corners = the frame's quarter points (half the width / height visible)
    expect(clientToFrame(rect, 1920, 1080, 0, 0)).toEqual({ x: 480, y: 270 });
    expect(clientToFrame(rect, 1920, 1080, 800, 450)).toEqual({ x: 1440, y: 810 });
    expect(clientToFrame(rect, 1920, 1080, 400, 225)).toEqual({ x: 960, y: 540 });
  });

  it('pan is clamped so the picture covers the tab; mapping follows the pan', () => {
    const { rect, pan } = zoomPicture(800, 450, 1920, 1080, 2, { x: 1000, y: -1000 });
    expect(pan).toEqual({ x: 400, y: -225 });
    // panned fully right: the tab's left edge shows the frame's left edge
    expect(clientToFrame(rect, 1920, 1080, 0, 0).x).toBe(0);
    expect(clientToFrame(rect, 1920, 1080, 0, 450).y).toBe(1080);
    // an axis that does not overflow stays centred
    expect(clampPan(800, 600, 1600, 500, { x: 0, y: 30 })).toEqual({ x: 0, y: 0 });
  });

  it('middle / Alt drags pan; a left drag orbits, normalised by the shown picture', () => {
    expect(isPanDrag({ button: 1, altKey: false })).toBe(true);
    expect(isPanDrag({ button: 0, altKey: true })).toBe(true);
    expect(isPanDrag({ button: 0, altKey: false })).toBe(false);
    expect(isPanDrag({ button: 2, altKey: false })).toBe(false);
    const rect = { left: -400, top: -225, width: 1600, height: 900 };
    expect(
      mapDragToPicture({ kind: 'drag', dx: 3, dy: 4, pan: false, viewHeight: 450 }, rect),
    ).toEqual({ kind: 'drag', dx: 3, dy: 4, pan: false, viewHeight: 900 });
    const wheel = { kind: 'wheel', deltaY: 1 };
    expect(mapDragToPicture(wheel, rect)).toBe(wheel);
  });
});
