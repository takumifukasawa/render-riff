import { describe, expect, it } from 'vitest';
import type { CaptureStatus } from '../../../shared/capture';
import type { PlacementState } from '../../../shared/output-placement';
import type { MidiStateEvent } from '../host/protocol';
import type { HostStats } from '../host/render-host';
import {
  captureChip,
  chipParts,
  chipRank,
  shortChipText,
  failureChip,
  iphoneAlertChip,
  LAYOUT_SET_COMMAND,
  layoutTabs,
  midiAlertChip,
  midiChip,
  scriptsChip,
  outputChip,
  outputDescription,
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
  visible: false,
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

  it('iPhone in the header only when the link needs a look (decision 0042)', () => {
    expect(iphoneAlertChip(null)).toBeNull();
    expect(iphoneAlertChip(capture())).toBeNull();
    expect(iphoneAlertChip(capture({ state: 'connected', link: 'usb' }))).toBeNull();
    expect(iphoneAlertChip(capture({ state: 'connecting' }))).toBeNull();
    expect(iphoneAlertChip(capture({ state: 'reconnecting', link: 'usb' }))?.text).toBe(
      'iPhone: reconnecting',
    );
    expect(iphoneAlertChip(capture({ lastError: 'link closed' }))).toMatchObject({
      text: 'iPhone: disconnected',
      tone: 'error',
    });
  });

  it('MIDI in the header only when it needs a look (decision 0042)', () => {
    expect(midiAlertChip(null)).toBeNull();
    expect(midiAlertChip(midi('ready', 1))).toBeNull();
    expect(midiAlertChip(midi('ready', 0))).toBeNull();
    expect(midiAlertChip(midi('disabled'))).toBeNull();
    expect(midiAlertChip(midi('unavailable'))).toMatchObject({
      text: 'MIDI: unavailable',
      tone: 'error',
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

describe('failureChip (V02: GPU / pass failures in the header, both layouts)', () => {
  const host = (o: Partial<HostStats> = {}): HostStats =>
    ({
      recovery: { state: 'ok', count: 0, lastMs: null, lastReason: null },
      panic: 'off',
      postFallback: false,
      failedPasses: [],
      skippedPasses: [],
      ...o,
    }) as HostStats;
  const restored = { state: 'restored' as const, skipped: [] };

  it('no chip while nothing is wrong, nor for a finished recovery (that one is in the console)', () => {
    expect(failureChip(undefined, undefined)).toBeNull();
    expect(failureChip(host(), restored)).toBeNull();
    expect(
      failureChip(
        host({ recovery: { state: 'ok', count: 2, lastMs: 900, lastReason: 'x' } }),
        restored,
      ),
    ).toBeNull();
  });

  it('says the failure in words, with the full status as its detail', () => {
    const lost = failureChip(
      host({ recovery: { state: 'recovering', count: 0, lastMs: null, lastReason: 'destroyed' } }),
      restored,
    );
    expect(lost).toMatchObject({ text: 'GPU: lost, recovering', tone: 'error' });
    expect(lost!.detail).toMatch(/GPU lost \(destroyed\)/);
    expect(
      failureChip(
        host({ recovery: { state: 'failed', count: 0, lastMs: null, lastReason: null } }),
        restored,
      ),
    ).toMatchObject({ text: 'GPU: failed, restart the app', tone: 'error' });
    expect(failureChip(host({ failedPasses: ['grade', 'bloom'] }), restored)).toMatchObject({
      text: 'Pass disabled: grade, bloom',
      tone: 'error',
      detail: 'pass disabled: grade, bloom (fallback blit)',
    });
    expect(failureChip(host(), { state: 'skipped', skipped: ['a', 'b'] })).toMatchObject({
      text: 'Last good not restored',
      tone: 'warn',
    });
  });

  it('the worst failure is the chip text; the others stay in the detail', () => {
    const c = failureChip(
      host({
        failedPasses: ['grade'],
        recovery: { state: 'failed', count: 0, lastMs: null, lastReason: null },
      }),
      { state: 'skipped', skipped: ['a'] },
    );
    expect(c!.text).toBe('GPU: failed, restart the app');
    const both = failureChip(host({ failedPasses: ['grade'] }), {
      state: 'skipped',
      skipped: ['a'],
    });
    expect(both!.text).toBe('Pass disabled: grade');
    expect(both!.detail).toMatch(/last-good not restored.*pass disabled: grade/);
  });
});

describe('chipParts (F411: a ticking rate gets a fixed-width slot)', () => {
  it('splits the digits of each "N fps" out of the text, nothing else', () => {
    expect(chipParts('Output: off-screen · windowed · 121 fps')).toEqual([
      { text: 'Output: off-screen · windowed · ', rate: false },
      { text: '121', rate: true },
      { text: ' fps', rate: false },
    ]);
    expect(chipParts('iPhone: USB · 0 fps').map((p) => p.rate)).toEqual([false, true, false]);
    // other numbers are not rates
    expect(chipParts('Output: display 2 · windowed')).toEqual([
      { text: 'Output: display 2 · windowed', rate: false },
    ]);
    expect(chipParts('MIDI: 3 devices')).toEqual([{ text: 'MIDI: 3 devices', rate: false }]);
    expect(chipParts('')).toEqual([]);
  });

  it('the parts join back to the text', () => {
    for (const t of [
      'iPhone: Wi-Fi · 60 fps',
      'Output: -',
      'Output: beside editor · windowed · 7 fps',
    ])
      expect(
        chipParts(t)
          .map((p) => p.text)
          .join(''),
      ).toBe(t);
  });
});

describe('shortened chips (UI12)', () => {
  it('keeps the label before the colon; a text without a label stays whole', () => {
    expect(shortChipText('MIDI: unavailable')).toBe('MIDI');
    expect(shortChipText('Output: beside editor · windowed · 120 fps')).toBe('Output');
    expect(shortChipText('Pass disabled: bloom')).toBe('Pass disabled');
    expect(shortChipText('Last good not restored')).toBe('Last good not restored');
    expect(shortChipText('Edit')).toBe('Edit');
  });
  it('a chip in a fault state outranks every healthy chip', () => {
    expect(chipRank('iphone', 'error')).toBeGreaterThan(chipRank('play', 'ok'));
    expect(chipRank('iphone', 'warn')).toBeGreaterThan(chipRank('play', 'idle'));
    expect(chipRank('iphone', 'error')).toBeGreaterThan(chipRank('play', 'warn'));
    expect(chipRank('play', 'ok')).toBeGreaterThan(chipRank('iphone', 'ok'));
  });
});

describe('layout tabs (WS01, decision 0013 addendum 2026-12-05)', () => {
  it('one tab per layout in order, named like the layouts, the switch key in the tooltip', () => {
    const tabs = layoutTabs();
    expect(tabs.map((t) => [t.id, t.label, t.testId])).toEqual([
      ['production', 'Production', 'header-layout-production'],
      ['show', 'Show', 'header-layout-show'],
    ]);
    for (const t of tabs) expect(t.tip).toMatch(new RegExp(`^${t.label} layout .*F5`));
    expect(LAYOUT_SET_COMMAND).toBe('layout.set');
  });
});

describe('scriptsChip (SB02)', () => {
  const d = { file: 'scripts/a.ts', line: 2, col: 5, message: 'syntax error: x' };
  it('shows only when a save waits for Restart or a load failed', () => {
    expect(scriptsChip(null)).toBeNull();
    expect(scriptsChip({ changed: false, diagnostics: [] })).toBeNull();
    expect(scriptsChip({ changed: true, diagnostics: [d] })).toMatchObject({
      text: 'Scripts changed: Restart to apply',
      tone: 'warn',
    });
    expect(scriptsChip({ changed: false, diagnostics: [d, d] })).toEqual({
      text: 'Script errors: 2',
      tone: 'error',
      detail: 'scripts/a.ts:2 syntax error: x',
    });
  });
});
