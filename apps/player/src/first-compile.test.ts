import { describe, expect, it } from 'vitest';
import type { ExportReady } from '../../desktop/src/renderer/src/host/protocol';
import { waitFirstCompile } from './first-compile';

const DONE: ExportReady = { stage3: true, compiling: 0, pending: [] };
const device = Promise.resolve({});
const sleep = () => new Promise<void>((ok) => setTimeout(ok, 0));

describe('waitFirstCompile (M2e)', () => {
  it('ends when the view is open, nothing is pending and no compile is in flight', async () => {
    const states: ExportReady[] = [
      { ...DONE, stage3: false },
      { ...DONE, pending: ['material file red.material.json'] },
      { ...DONE, compiling: 1 },
      DONE,
    ];
    let asked = 0;
    const ready = async () => states[asked++]!;
    expect(await waitFirstCompile({ ready, device, sleep })).toBe('ready');
    expect(asked).toBe(4);
  });

  it('is bounded, and ends at once without a device or when the output cannot answer', async () => {
    const never = async () => ({ ...DONE, compiling: 1 });
    expect(await waitFirstCompile({ ready: never, device, sleep, timeoutMs: 20 })).toBe('timeout');
    const none = Promise.reject(new Error('no device'));
    expect(await waitFirstCompile({ ready: never, device: none, sleep })).toBe('failed');
    const broken = () => Promise.reject(new Error('closed'));
    expect(await waitFirstCompile({ ready: broken, device, sleep })).toBe('failed');
  });
});
