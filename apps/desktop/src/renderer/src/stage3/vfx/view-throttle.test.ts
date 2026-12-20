import { describe, expect, it } from 'vitest';
import { createVfxLayer, paramsVfxLayer } from '@render-riff/vfx';
import {
  createViewThrottleFollower,
  updateViewThrottleFollower,
  followingViewThrottleFollower,
} from './view-throttle';
import { getParam, setParamAny } from '@render-riff/params';

function setup(initial = 0) {
  const layer = createVfxLayer({ initialThrottle: [initial] });
  const set = paramsVfxLayer(layer, 'pointcloud');
  const f = createViewThrottleFollower(set);
  const thr = () => getParam(set, 'throttle') as number;
  return { set, f, thr };
}

describe('PointCloud throttle follows the view transition', () => {
  it('rises with the third-person transition and returns when going back', () => {
    const { f, thr } = setup(0.2);
    updateViewThrottleFollower(f, 'phone', 1);
    expect(thr()).toBe(0.2); // no transition: untouched
    updateViewThrottleFollower(f, 'free', 1); // transition starts
    expect(thr()).toBeCloseTo(0.2);
    updateViewThrottleFollower(f, 'free', 0.5);
    expect(thr()).toBeCloseTo(0.2 + 0.8 * 0.5);
    updateViewThrottleFollower(f, 'free', 0);
    expect(thr()).toBeCloseTo(1);
    updateViewThrottleFollower(f, 'free', 0); // settled: nothing more
    expect(thr()).toBeCloseTo(1);
    updateViewThrottleFollower(f, 'phone', 0); // back
    updateViewThrottleFollower(f, 'phone', 0.5);
    expect(thr()).toBeCloseTo(0.6);
    updateViewThrottleFollower(f, 'phone', 1);
    expect(thr()).toBeCloseTo(0.2);
  });

  it('manual wins: a value set while idle skips the next transition, then following resumes', () => {
    const { set, f, thr } = setup(0);
    updateViewThrottleFollower(f, 'phone', 1);
    setParamAny(set, 'throttle', 0.7); // operator / MIDI
    updateViewThrottleFollower(f, 'free', 1);
    updateViewThrottleFollower(f, 'free', 0.5);
    updateViewThrottleFollower(f, 'free', 0);
    expect(thr()).toBe(0.7);
    expect(followingViewThrottleFollower(f)).toBe(false);
    // no further manual writes: the way back follows (to the value it started from = 0.7: unchanged)
    updateViewThrottleFollower(f, 'phone', 0.5);
    updateViewThrottleFollower(f, 'phone', 1);
    expect(thr()).toBeCloseTo(0.7);
    // next rise follows again
    updateViewThrottleFollower(f, 'free', 1);
    updateViewThrottleFollower(f, 'free', 0);
    expect(thr()).toBeCloseTo(1);
  });

  it('manual wins mid-transition: following stops at once and the operator value stays', () => {
    const { set, f, thr } = setup(0);
    updateViewThrottleFollower(f, 'phone', 1);
    updateViewThrottleFollower(f, 'free', 1);
    updateViewThrottleFollower(f, 'free', 0.6);
    expect(thr()).toBeCloseTo(0.4);
    setParamAny(set, 'throttle', 0.05); // knob moved during the transition
    updateViewThrottleFollower(f, 'free', 0.3);
    updateViewThrottleFollower(f, 'free', 0);
    expect(thr()).toBe(0.05);
    // the next transition (back) is not blocked by that write
    updateViewThrottleFollower(f, 'phone', 0);
    updateViewThrottleFollower(f, 'phone', 0.5);
    expect(thr()).not.toBe(0.05);
  });

  it('its own writes are not mistaken for manual ones', () => {
    const { f, thr } = setup(0);
    updateViewThrottleFollower(f, 'phone', 1);
    updateViewThrottleFollower(f, 'free', 1);
    updateViewThrottleFollower(f, 'free', 0.5);
    updateViewThrottleFollower(f, 'free', 0);
    updateViewThrottleFollower(f, 'phone', 0);
    updateViewThrottleFollower(f, 'phone', 1);
    expect(thr()).toBeCloseTo(0);
    updateViewThrottleFollower(f, 'free', 1);
    updateViewThrottleFollower(f, 'free', 0);
    expect(thr()).toBeCloseTo(1); // would stay 0 if a self-write had been counted as manual
  });

  it('reversing mid-way keeps the original return value', () => {
    const { f, thr } = setup(0.1);
    updateViewThrottleFollower(f, 'phone', 1);
    updateViewThrottleFollower(f, 'free', 1);
    updateViewThrottleFollower(f, 'free', 0.5); // up to 0.55
    updateViewThrottleFollower(f, 'phone', 0.5); // reverse
    updateViewThrottleFollower(f, 'phone', 1);
    expect(thr()).toBeCloseTo(0.1);
  });
});
