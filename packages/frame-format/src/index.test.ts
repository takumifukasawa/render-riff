import { describe, expect, it } from 'vitest';
import { FRAME_FORMAT_VERSION, type FrameHeader } from './index';

describe('frame-format', () => {
  it('exposes a version and a header type', () => {
    const h: FrameHeader = { version: FRAME_FORMAT_VERSION, width: 1, height: 1 };
    expect(h.version).toBe(0);
  });
});
