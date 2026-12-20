import { describe, expect, it } from 'vitest';
import {
  backgroundSwitches,
  editorFrameOptions,
  isBackgroundMode,
  isOffscreen,
  offscreenPosition,
  OFFSCREEN_GAP,
  outputFrameOptions,
  windowOptionsFor,
} from './window-options';

const LAPTOP = { x: 0, y: 0, width: 1512, height: 982 };
const LEFT_TALL = { x: -1080, y: -400, width: 1080, height: 1920 };
const RIGHT = { x: 1512, y: 100, width: 2560, height: 1440 };
const WIN = { width: 1280, height: 800 };

describe('windowOptionsFor', () => {
  it('foreground (default): shows immediately, throttling untouched', () => {
    const o = windowOptionsFor({});
    expect(o.show).toBe(true);
    expect(o.backgroundThrottling).toBe(true);
    expect(o.showInactiveOnReady).toBe(false);
    expect(o.offscreen).toBeUndefined();
    expect(windowOptionsFor({}, [LAPTOP]).offscreen).toBeUndefined();
  });
  it('background: hidden until ready, shown inactive, no throttling', () => {
    const o = windowOptionsFor({ RENDER_RIFF_BACKGROUND: '1' });
    expect(o.show).toBe(false);
    expect(o.backgroundThrottling).toBe(false);
    expect(o.showInactiveOnReady).toBe(true);
  });
  it('only "1" enables background mode', () => {
    expect(isBackgroundMode({ RENDER_RIFF_BACKGROUND: '0' })).toBe(false);
    expect(isBackgroundMode({ RENDER_RIFF_BACKGROUND: '' })).toBe(false);
    expect(isBackgroundMode({ RENDER_RIFF_BACKGROUND: '1' })).toBe(true);
  });
  it('CLAUDECODE implies background unless BACKGROUND=0', () => {
    expect(isBackgroundMode({})).toBe(false);
    expect(isBackgroundMode({ CLAUDECODE: '' })).toBe(false);
    expect(isBackgroundMode({ CLAUDECODE: '1' })).toBe(true);
    expect(isBackgroundMode({ CLAUDECODE: '1', RENDER_RIFF_BACKGROUND: '0' })).toBe(false);
    expect(windowOptionsFor({ CLAUDECODE: '1' }).showInactiveOnReady).toBe(true);
    expect(windowOptionsFor({ CLAUDECODE: '1', RENDER_RIFF_BACKGROUND: '0' }).show).toBe(true);
  });

  it('background: placed off every display, frameless so macOS does not clamp it back', () => {
    for (const displays of [
      [LAPTOP],
      [LAPTOP, RIGHT],
      [LEFT_TALL, LAPTOP],
      [RIGHT, LEFT_TALL, LAPTOP],
    ]) {
      const o = windowOptionsFor({ RENDER_RIFF_BACKGROUND: '1' }, displays);
      expect(o.offscreen).toMatchObject({ frame: false, enableLargerThanScreen: true });
      const { x, y } = o.offscreen!;
      expect(isOffscreen({ x, y, ...WIN }, displays)).toBe(true);
    }
    expect(offscreenPosition([LAPTOP, RIGHT])).toEqual({ x: 1512 + 2560 + OFFSCREEN_GAP, y: 0 });
    expect(offscreenPosition([LEFT_TALL, LAPTOP])).toEqual({ x: 1512 + OFFSCREEN_GAP, y: -400 });
  });
});

describe('isOffscreen', () => {
  it('any overlap with a display counts as on screen', () => {
    expect(isOffscreen({ x: 232, y: 38, ...WIN }, [LAPTOP])).toBe(false);
    expect(isOffscreen({ x: 1472, y: 38, ...WIN }, [LAPTOP])).toBe(false); // 40 px strip left
    expect(isOffscreen({ x: 1512, y: 38, ...WIN }, [LAPTOP])).toBe(true);
    expect(isOffscreen({ x: 1712, y: 0, ...WIN }, [LAPTOP, RIGHT])).toBe(false);
  });
});

describe('backgroundSwitches', () => {
  it('keeps an occluded / off-screen window rendering, background mode only', () => {
    expect(backgroundSwitches({})).toEqual([]);
    expect(backgroundSwitches({ CLAUDECODE: '1', RENDER_RIFF_BACKGROUND: '0' })).toEqual([]);
    expect(backgroundSwitches({ RENDER_RIFF_BACKGROUND: '1' })).toEqual([
      'disable-backgrounding-occluded-windows',
      'disable-renderer-backgrounding',
      'disable-background-timer-throttling',
    ]);
    expect(backgroundSwitches({ CLAUDECODE: '1' })).toHaveLength(3);
  });
});

describe('outputFrameOptions (T423)', () => {
  it('macOS foreground: hidden title bar with traffic lights, never frame:false', () => {
    const f = outputFrameOptions({}, 'darwin');
    expect(f.options).toMatchObject({ titleBarStyle: 'hidden', enableLargerThanScreen: true });
    expect(f.options).not.toHaveProperty('frame');
    expect(f.trafficLights).toBe(true);
  });
  it('background mode: frameless on every platform (off-screen clamp), no traffic lights', () => {
    for (const p of ['darwin', 'win32', 'linux']) {
      const f = outputFrameOptions({ RENDER_RIFF_BACKGROUND: '1' }, p);
      expect(f.options).toEqual({ frame: false, enableLargerThanScreen: true });
      expect(f.trafficLights).toBe(false);
    }
    expect(outputFrameOptions({ CLAUDECODE: '1' }, 'darwin').trafficLights).toBe(false);
  });
  it('other platforms foreground: frameless, the page drag strip moves it', () => {
    expect(outputFrameOptions({}, 'win32').options).toEqual({
      frame: false,
      enableLargerThanScreen: true,
    });
  });
});

describe('editorFrameOptions (U11, UI04)', () => {
  it('macOS foreground: hiddenInset title bar, traffic lights centred in the header row', () => {
    const f = editorFrameOptions({}, 'darwin');
    expect(f.kind).toBe('mac');
    expect(f.options.titleBarStyle).toBe('hiddenInset');
    expect(f.options.trafficLightPosition).toEqual({ x: 14, y: 14 });
    expect(f.options.frame).toBeUndefined(); // the traffic lights are kept
  });
  it('Windows and Linux foreground: frameless, the page draws the title bar', () => {
    for (const [platform, kind] of [
      ['win32', 'win'],
      ['linux', 'linux'],
    ] as const) {
      const f = editorFrameOptions({}, platform);
      expect(f.kind).toBe(kind);
      expect(f.options).toEqual({ frame: false });
    }
  });
  it('background mode (agents / e2e) adds no frame option and no title bar, on every platform', () => {
    for (const p of ['darwin', 'win32', 'linux'])
      expect(editorFrameOptions({ RENDER_RIFF_BACKGROUND: '1' }, p)).toEqual({
        options: {},
        kind: 'none',
      });
    expect(editorFrameOptions({ CLAUDECODE: '1' }, 'darwin').kind).toBe('none');
  });
  it('background mode: the merged editor window options are frameless, off-screen, shown inactive', () => {
    // what main/index.ts spreads into the editor's BrowserWindow: frame options, then the off-screen ones
    for (const p of ['darwin', 'win32', 'linux']) {
      const env = { RENDER_RIFF_BACKGROUND: '1' };
      const merged = {
        ...editorFrameOptions(env, p).options,
        ...windowOptionsFor(env, [LAPTOP]).offscreen,
      };
      expect(merged.frame).toBe(false);
      expect(merged).not.toHaveProperty('titleBarStyle');
      expect(merged).toMatchObject({ enableLargerThanScreen: true });
      expect(isOffscreen({ x: merged.x!, y: merged.y!, ...WIN }, [LAPTOP])).toBe(true);
      expect(windowOptionsFor(env, [LAPTOP])).toMatchObject({
        show: false,
        showInactiveOnReady: true,
        backgroundThrottling: false,
      });
      // the output window: frameless too, whatever the platform
      expect(outputFrameOptions(env, p).options.frame).toBe(false);
    }
  });
});
