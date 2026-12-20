import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RENDER_RESOLUTION,
  fitResolution,
  isRenderResolutionPreset,
  letterbox,
  presetSize,
} from './render-resolution';

describe('render resolution', () => {
  it('presets are 16:9 and independent of the canvas; native is the canvas size', () => {
    expect(DEFAULT_RENDER_RESOLUTION).toBe('1080p');
    const canvas = { width: 1000, height: 700 };
    expect(presetSize('720p', canvas)).toEqual({ width: 1280, height: 720 });
    expect(presetSize('1080p', canvas)).toEqual({ width: 1920, height: 1080 });
    expect(presetSize('4k', canvas)).toEqual({ width: 3840, height: 2160 });
    expect(presetSize('native', canvas)).toEqual(canvas);
    expect(presetSize('native', { width: 0, height: 0 })).toEqual({ width: 1, height: 1 });
    expect(isRenderResolutionPreset('4k')).toBe(true);
    expect(isRenderResolutionPreset('8k')).toBe(false);
  });

  it('SC08 fitResolution: the target aspect inside the box, never above the target', () => {
    const box = { width: 1920, height: 1080 };
    expect(fitResolution({ width: 3200, height: 1800 }, box)).toEqual(box);
    expect(fitResolution({ width: 2000, height: 2000 }, box)).toEqual({
      width: 1080,
      height: 1080,
    });
    expect(fitResolution({ width: 4000, height: 1000 }, box)).toEqual({ width: 1920, height: 480 });
    expect(fitResolution({ width: 800, height: 600 }, box)).toEqual({ width: 800, height: 600 });
    expect(fitResolution({ width: 0, height: 0 }, box)).toEqual({ width: 1, height: 1 });
  });

  it('letterbox: same size = full target; wider target = pillarbox; taller = letterbox', () => {
    expect(letterbox({ width: 640, height: 360 }, { width: 640, height: 360 })).toEqual({
      x: 0,
      y: 0,
      width: 640,
      height: 360,
    });
    // 16:9 into 4:3: bars top and bottom
    expect(letterbox({ width: 1920, height: 1080 }, { width: 1024, height: 768 })).toEqual({
      x: 0,
      y: 96,
      width: 1024,
      height: 576,
    });
    // 16:9 into a wide strip: bars left and right
    expect(letterbox({ width: 1920, height: 1080 }, { width: 1000, height: 270 })).toEqual({
      x: 260,
      y: 0,
      width: 480,
      height: 270,
    });
    // scaled 1:2 exactly
    expect(letterbox({ width: 1920, height: 1080 }, { width: 960, height: 540 })).toEqual({
      x: 0,
      y: 0,
      width: 960,
      height: 540,
    });
  });
});
