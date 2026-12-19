// CA8a (decision 0037 Test plan C4): the committed audio fixture equals what the deterministic
// generator writes, and its header / clicks are what the e2e expects.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CLICK_INTERVAL_SAMPLES,
  CLICK_PEAK,
  CLICK_SAMPLES,
  FIXTURE_PATH,
  SAMPLE_RATE,
  clickSamples,
  clickWav,
} from './gen-fixture-wav.mjs';

describe('gen-fixture-wav (click-2s.wav)', () => {
  it('the committed fixture equals the generator output byte for byte (fix: node scripts/gen-fixture-wav.mjs)', () => {
    expect(readFileSync(FIXTURE_PATH).equals(clickWav())).toBe(true);
  });

  it('is reproducible: two runs give the same bytes', () => {
    expect(clickWav().equals(clickWav())).toBe(true);
  });

  it('2 s mono 16-bit PCM at 8 kHz (a 44-byte header + 32 000 bytes)', () => {
    const b = clickWav();
    expect(b.length).toBe(44 + SAMPLE_RATE * 2 * 2);
    expect(b.toString('ascii', 0, 4)).toBe('RIFF');
    expect(b.toString('ascii', 8, 12)).toBe('WAVE');
    expect(b.readUInt16LE(20)).toBe(1); // PCM
    expect(b.readUInt16LE(22)).toBe(1); // mono
    expect(b.readUInt32LE(24)).toBe(SAMPLE_RATE);
    expect(b.readUInt16LE(34)).toBe(16);
    expect(b.readUInt32LE(40)).toBe(SAMPLE_RATE * 2 * 2);
  });

  it('a click every 0.5 s starting at full amplitude; exact silence between', () => {
    const s = clickSamples();
    const onsets = [];
    for (let i = 0; i < s.length; i++)
      if (s[i] !== 0 && (i === 0 || s[i - 1] === 0)) onsets.push(i);
    // a click's square wave has no zero inside it, so each click has one onset
    expect(onsets).toEqual([0, 1, 2, 3].map((k) => k * CLICK_INTERVAL_SAMPLES));
    expect(s[0]).toBe(CLICK_PEAK);
    expect(s[CLICK_SAMPLES]).toBe(0);
    expect(s[CLICK_INTERVAL_SAMPLES - 1]).toBe(0);
  });
});
