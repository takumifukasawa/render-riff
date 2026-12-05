import { describe, expect, it } from 'vitest';
import { clientToFrame, fitPicture } from './picture-fit';

describe('RS01 fitPicture', () => {
  it('keeps the frame aspect when the tab is wider (pillarbox, centred)', () => {
    expect(fitPicture(400, 100, 200, 100)).toEqual({ left: 100, top: 0, width: 200, height: 100 });
  });
  it('keeps the frame aspect when the tab is taller (letterbox, centred)', () => {
    expect(fitPicture(200, 300, 200, 100)).toEqual({ left: 0, top: 100, width: 200, height: 100 });
  });
  it('fills the tab when the aspects match', () => {
    expect(fitPicture(640, 360, 1280, 720)).toEqual({ left: 0, top: 0, width: 640, height: 360 });
  });
  it('fills the box for an empty frame', () => {
    expect(fitPicture(50, 40, 0, 0)).toEqual({ left: 0, top: 0, width: 50, height: 40 });
  });
});

describe('RS01 clientToFrame: input maps through the drawn rect', () => {
  it('the centre and corners of the fitted rect land on the frame centre and corners', () => {
    // tab at client (10, 20), 400 x 100; old frame 200 x 100 still shown during a resize
    const f = fitPicture(400, 100, 200, 100);
    const rect = { ...f, left: 10 + f.left, top: 20 + f.top };
    expect(clientToFrame(rect, 200, 100, 10 + 200, 20 + 50)).toEqual({ x: 100, y: 50 });
    expect(clientToFrame(rect, 200, 100, 10 + 100, 20)).toEqual({ x: 0, y: 0 });
    expect(clientToFrame(rect, 200, 100, 10 + 300, 20 + 100)).toEqual({ x: 200, y: 100 });
  });
});
