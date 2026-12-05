import { describe, expect, it } from 'vitest';
import { monitorFrameName } from '../shared/monitors';
import { decideMonitorOpen, monitorWindowOptions } from './monitor-windows';
import { isOffscreen, OFFSCREEN_GAP } from './window-options';

const LAPTOP = { x: 0, y: 0, width: 1512, height: 982 };
const RIGHT = { x: 1512, y: 100, width: 2560, height: 1440 };
const BG = { RENDER_RIFF_BACKGROUND: '1' };

describe('monitor windows (main process, T421)', () => {
  it('allows only about:blank with a monitor frame name', () => {
    const ok = { url: 'about:blank', frameName: monitorFrameName('game') };
    expect(decideMonitorOpen(ok, {}, [LAPTOP]).action).toBe('allow');
    expect(decideMonitorOpen({ ...ok, url: '' }, {}, [LAPTOP]).action).toBe('allow');
    expect(decideMonitorOpen({ ...ok, url: 'https://example.com' }, {}, [LAPTOP]).action).toBe(
      'deny',
    );
    expect(decideMonitorOpen({ url: 'about:blank', frameName: '' }, {}, [LAPTOP]).action).toBe(
      'deny',
    );
    expect(
      decideMonitorOpen({ url: 'about:blank', frameName: 'render-riff-monitor-x' }, {}, [LAPTOP])
        .action,
    ).toBe('deny');
    // SM01: the scene monitor is gone (decision 0018 Q152): its frame name is refused
    expect(
      decideMonitorOpen({ url: 'about:blank', frameName: 'render-riff-monitor-scene' }, {}, [
        LAPTOP,
      ]).action,
    ).toBe('deny');
  });

  it('background mode: hidden, off-screen right of every display, frameless, not focusable, unthrottled', () => {
    const m = monitorWindowOptions(
      { url: 'about:blank', frameName: monitorFrameName('game') },
      BG,
      [LAPTOP, RIGHT],
    )!;
    expect(m.monitor).toBe('game');
    const o = m.options;
    expect(o.show).toBe(false);
    expect(o.focusable).toBe(false);
    expect(o.frame).toBe(false);
    expect(o.enableLargerThanScreen).toBe(true);
    expect(o.x).toBe(RIGHT.x + RIGHT.width + OFFSCREEN_GAP);
    expect(
      isOffscreen({ x: o.x!, y: o.y!, width: o.width!, height: o.height! }, [LAPTOP, RIGHT]),
    ).toBe(true);
    expect(o.webPreferences).toMatchObject({
      sandbox: true,
      contextIsolation: true,
      backgroundThrottling: false,
    });
    expect(o.webPreferences?.preload).toBeUndefined();
  });

  it('foreground: still created hidden (shown inactive by the main process), OS-placed, focusable', () => {
    const o = monitorWindowOptions(
      { url: 'about:blank', frameName: monitorFrameName('game') },
      {},
      [LAPTOP],
    )!.options;
    expect(o.show).toBe(false);
    expect(o.x).toBeUndefined();
    expect(o.frame).toBeUndefined();
    expect(o.focusable).toBeUndefined();
    expect(o.webPreferences?.backgroundThrottling).toBe(false);
  });
});
