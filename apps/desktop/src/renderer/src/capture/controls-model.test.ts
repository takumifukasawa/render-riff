import { describe, expect, it } from 'vitest';
import { clipLabel, formatBytes, formatElapsed } from './controls-model';

describe('controls model', () => {
  it('formats elapsed time', () => {
    expect(formatElapsed(0)).toBe('0:00');
    expect(formatElapsed(5_400)).toBe('0:05');
    expect(formatElapsed(65_400, true)).toBe('1:05.4');
    expect(formatElapsed(-5)).toBe('0:00');
  });
  it('formats sizes and clip labels', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2 KB');
    expect(formatBytes(3 * 1024 * 1024)).toBe('3.0 MB');
    const l = clipLabel({
      file: 'a.rrclip',
      bytes: 1024 * 1024,
      frames: 150,
      durationMs: 5000,
      modifiedAt: 0,
      recovered: true,
    });
    expect(l).toMatch(/\d\d:\d\d:\d\d · 0:05 · 150 fr · 1.0 MB · recovered/);
  });
});

import type { CaptureStatus } from '../../../shared/capture';
import { clampSeekIndex, summarizeConnection } from './controls-model';
import { emptyCaptureStats } from '../../../shared/capture';

const st = (o: Partial<CaptureStatus>): CaptureStatus => ({
  state: 'idle',
  target: null,
  link: null,
  endpoint: null,
  lastError: null,
  device: null,
  stats: emptyCaptureStats(),
  ...o,
});

describe('summarizeConnection', () => {
  it('handles no status / idle', () => {
    expect(summarizeConnection(null).tone).toBe('idle');
    expect(summarizeConnection(st({})).label).toBe('capture: not connected');
  });
  it('shows no-device and link-closed errors while idle or reconnecting', () => {
    const a = summarizeConnection(st({ lastError: 'no USB device found' }));
    expect(a).toMatchObject({ tone: 'error', detail: 'no USB device found' });
    const b = summarizeConnection(
      st({ state: 'reconnecting', link: 'usb', lastError: 'usb:3:47800: link closed' }),
    );
    expect(b.tone).toBe('error');
    expect(b.detail).toContain('link closed');
  });
  it('connected USB is ok, Wi-Fi warns, device error is an error', () => {
    expect(summarizeConnection(st({ state: 'connected', link: 'usb' })).tone).toBe('ok');
    const w = summarizeConnection(st({ state: 'connected', link: 'wifi' }));
    expect(w.tone).toBe('warn');
    expect(w.detail).toMatch(/unencrypted/);
    const d = summarizeConnection(
      st({ state: 'connected', link: 'usb', lastError: 'device: E1: boom' }),
    );
    expect(d).toMatchObject({ tone: 'error', detail: 'device: E1: boom' });
  });
});

describe('clampSeekIndex', () => {
  it('stays inside the clip', () => {
    expect(clampSeekIndex(-3, 10)).toBe(0);
    expect(clampSeekIndex(99, 10)).toBe(9);
    expect(clampSeekIndex(4.4, 10)).toBe(4);
    expect(clampSeekIndex(5, 0)).toBe(0);
    expect(clampSeekIndex(NaN, 10)).toBe(0);
  });
});
