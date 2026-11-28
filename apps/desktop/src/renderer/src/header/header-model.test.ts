import { describe, expect, it } from 'vitest';
import type { CaptureStatus } from '../../../shared/capture';
import type { PlacementState } from '../../../shared/output-placement';
import type { MidiStateEvent } from '../host/protocol';
import {
  captureChip,
  midiChip,
  outputChip,
  outputDescription,
  transportState,
} from './header-model';

const capture = (o: Partial<CaptureStatus> = {}): CaptureStatus =>
  ({
    state: 'idle',
    target: null,
    link: null,
    endpoint: null,
    lastError: null,
    device: null,
    stats: { fps: 0 },
    ...o,
  }) as CaptureStatus;

const placement = (o: Partial<PlacementState> = {}): PlacementState => ({
  displays: [],
  settings: { choice: { kind: 'beside' }, alwaysOnTop: false },
  target: 'beside',
  displayIndex: null,
  fellBack: false,
  background: false,
  manual: 'auto',
  fullscreen: false,
  ...o,
});

const midi = (status: MidiStateEvent['status'], n = 0): MidiStateEvent => ({
  status,
  devices: Array.from({ length: n }, (_, i) => ({ id: String(i), name: `d${i}` })),
  mapping: [],
  learning: null,
  slots: [],
});

describe('header chips (U04): always text, the tone only adds to it', () => {
  it('iPhone', () => {
    expect(captureChip(null)).toMatchObject({ text: 'iPhone: no status', tone: 'idle' });
    expect(captureChip(capture())).toMatchObject({ text: 'iPhone: not connected', tone: 'idle' });
    expect(
      captureChip(capture({ state: 'connected', link: 'usb', stats: { fps: 29.6 } as never })),
    ).toMatchObject({ text: 'iPhone: USB · 30 fps', tone: 'ok' });
    expect(captureChip(capture({ state: 'connected', link: 'wifi' }))).toMatchObject({
      text: 'iPhone: Wi-Fi · 0 fps',
      tone: 'warn',
    });
    expect(captureChip(capture({ state: 'reconnecting', link: 'usb' })).text).toBe(
      'iPhone: reconnecting',
    );
    expect(captureChip(capture({ lastError: 'link closed' }))).toMatchObject({
      text: 'iPhone: disconnected',
      tone: 'error',
      detail: 'link closed',
    });
  });

  it('MIDI: device count', () => {
    expect(midiChip(null).text).toBe('MIDI: starting');
    expect(midiChip(midi('unavailable'))).toMatchObject({
      text: 'MIDI: unavailable',
      tone: 'error',
    });
    expect(midiChip(midi('ready'))).toMatchObject({ text: 'MIDI: no devices', tone: 'idle' });
    expect(midiChip(midi('ready', 1))).toMatchObject({ text: 'MIDI: 1 device', tone: 'ok' });
    expect(midiChip(midi('ready', 3)).text).toBe('MIDI: 3 devices');
  });

  it('output: display, windowed / fullscreen, fps', () => {
    expect(outputChip(null, null).text).toBe('Output: -');
    expect(outputChip(placement(), 59.7).text).toBe('Output: beside editor · windowed · 60 fps');
    expect(
      outputChip(placement({ target: 'display', displayIndex: 1, fullscreen: true }), 60).text,
    ).toBe('Output: display 2 · fullscreen · 60 fps');
    expect(outputChip(placement({ background: true, target: 'offscreen' }), 0).text).toBe(
      'Output: off-screen · windowed · 0 fps',
    );
    expect(outputChip(placement(), null).text).toBe('Output: beside editor · windowed');
  });

  it('output description (console)', () => {
    expect(outputDescription(placement({ fellBack: true }))).toBe(
      'beside the editor (chosen display not available), windowed',
    );
    expect(outputDescription(placement({ background: true, fullscreen: true }))).toBe(
      'off-screen (background mode), fullscreen',
    );
  });
});

describe('transport (U04): drives the capture clip playback, the only playback the app has', () => {
  it('stopped: play enabled, pause / stop disabled', () => {
    expect(transportState(undefined)).toEqual({
      state: 'stopped',
      canPlay: true,
      canPause: false,
      canStop: false,
    });
  });
  it('playing / paused', () => {
    const p = { active: true, file: 'a', loop: true, paused: false, index: 3, count: 9, loops: 0 };
    expect(transportState(p)).toEqual({
      state: 'playing',
      canPlay: false,
      canPause: true,
      canStop: true,
    });
    expect(transportState({ ...p, paused: true })).toEqual({
      state: 'paused',
      canPlay: true,
      canPause: false,
      canStop: true,
    });
  });
});
