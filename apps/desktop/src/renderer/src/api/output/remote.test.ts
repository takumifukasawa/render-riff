import { describe, expect, it } from 'vitest';
import type { CaptureStatus } from '../../../../shared/capture';
import type { RemoteStateEvent } from '../../host/protocol';
import { remoteGetApi, remotePresetApi } from './remote';

const state: RemoteStateEvent = {
  open: true,
  rev: 3,
  inputs: 10,
  dropped: 1,
  stale: 0,
  limited: 2,
  limitedOpen: 1,
  unsent: 0,
  problems: ['Lanes / fader x.y: unknown param x.y'],
  presets: ['calm'],
  lastInput: { at: 10_050, t: 10_020, what: 'grade.gain' },
};

const capture = (clockOffsetMs: number | null) =>
  ({
    state: 'connected',
    link: 'usb',
    stats: { clockOffsetMs },
  }) as unknown as CaptureStatus;

describe('remote.get (F5-8)', () => {
  it('answers the remote state, the link and the touch -> output latency', () => {
    const r = remoteGetApi({ remote: () => state, capture: () => capture(-5) });
    expect(r).toEqual({
      available: true,
      link: { state: 'connected', kind: 'usb' },
      ...state,
      // at - (t - offset) = 10050 - (10020 + 5)
      latencyMs: 25,
    });
  });

  it('no clock offset: latency null; no capture status: link null', () => {
    expect(remoteGetApi({ remote: () => state, capture: () => capture(null) }).latencyMs).toBe(
      null,
    );
    expect(remoteGetApi({ remote: () => state, capture: () => null }).link).toBe(null);
  });

  it('no remote wired: available false, zero counts', () => {
    const r = remoteGetApi({ remote: () => null, capture: () => null });
    expect(r).toMatchObject({ available: false, open: false, inputs: 0, lastInput: null });
  });
});

describe('remote.preset (F5-R1)', () => {
  const src = (
    reply?: Awaited<ReturnType<NonNullable<Parameters<typeof remotePresetApi>[0]['recall']>>>,
  ) => ({
    remote: () => state,
    capture: () => null,
    recall: reply ? async () => reply : undefined,
  });

  it('answers what was written', async () => {
    const r = await remotePresetApi(
      src({ ok: true, name: 'calm', written: ['fx.gain'], warnings: [] }),
      { name: 'calm' },
    );
    expect(r).toEqual({ name: 'calm', written: ['fx.gain'], warnings: [] });
  });

  it('an unknown name / no name / no layout fail', async () => {
    await expect(
      remotePresetApi(src({ ok: false, message: 'no preset "x"' }), { name: 'x' }),
    ).rejects.toMatchObject({ apiError: { code: 'invalid' } });
    await expect(remotePresetApi(src(), {})).rejects.toMatchObject({
      apiError: { code: 'invalid' },
    });
    await expect(remotePresetApi(src(), { name: 'a' })).rejects.toMatchObject({
      apiError: { code: 'noOutput' },
    });
  });

  it('remote.get carries the preset names', () => {
    expect(remoteGetApi({ remote: () => state, capture: () => null }).presets).toEqual(['calm']);
  });
});
