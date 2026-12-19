#!/usr/bin/env node
// CA8a (decision 0037 Test plan C4): writes the audio e2e fixture
// `apps/desktop/e2e/fixtures/audio/click-2s.wav`: 2 s, mono, 16-bit PCM, 8 kHz, a click every
// 0.5 s (onsets at samples 0, 4000, 8000, 12000). Deterministic: integer arithmetic only (no
// Math.sin, no randomness, no clock), so the bytes are the same on every machine; the vitest
// (gen-fixture-wav.test.mjs) checks the committed file equals them.
//
// A click: a 2 kHz square wave (period 4 samples: + + - -) whose amplitude falls linearly from
// CLICK_PEAK to 0 over CLICK_SAMPLES (10 ms); its first sample is at full amplitude, so an
// AnalyserNode sees the onset within one sample. Silence (exact zeros) between clicks.
//
// Usage: node scripts/gen-fixture-wav.mjs          (write the file)
//        node scripts/gen-fixture-wav.mjs --check  (exit 1 when the committed file differs)
import { Buffer } from 'node:buffer';
import console from 'node:console';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const SAMPLE_RATE = 8000;
export const SECONDS = 2;
export const CLICK_INTERVAL_SAMPLES = 4000; // 0.5 s
export const CLICK_SAMPLES = 80; // 10 ms
export const CLICK_PEAK = 24000;

export const FIXTURE_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'apps',
  'desktop',
  'e2e',
  'fixtures',
  'audio',
  'click-2s.wav',
);

/** The PCM samples (Int16 values) of the fixture. */
export function clickSamples() {
  const n = SAMPLE_RATE * SECONDS;
  const out = new Int16Array(n);
  for (let start = 0; start < n; start += CLICK_INTERVAL_SAMPLES) {
    for (let i = 0; i < CLICK_SAMPLES && start + i < n; i++) {
      const amp = Math.floor((CLICK_PEAK * (CLICK_SAMPLES - i)) / CLICK_SAMPLES);
      out[start + i] = (i & 2) === 0 ? amp : -amp;
    }
  }
  return out;
}

/** The whole RIFF / WAVE file (44-byte header + little-endian PCM). */
export function clickWav() {
  const samples = clickSamples();
  const dataBytes = samples.length * 2;
  const b = Buffer.alloc(44 + dataBytes);
  b.write('RIFF', 0, 'ascii');
  b.writeUInt32LE(36 + dataBytes, 4);
  b.write('WAVE', 8, 'ascii');
  b.write('fmt ', 12, 'ascii');
  b.writeUInt32LE(16, 16); // fmt chunk size
  b.writeUInt16LE(1, 20); // PCM
  b.writeUInt16LE(1, 22); // mono
  b.writeUInt32LE(SAMPLE_RATE, 24);
  b.writeUInt32LE(SAMPLE_RATE * 2, 28); // byte rate
  b.writeUInt16LE(2, 32); // block align
  b.writeUInt16LE(16, 34); // bits per sample
  b.write('data', 36, 'ascii');
  b.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < samples.length; i++) b.writeInt16LE(samples[i], 44 + i * 2);
  return b;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const bytes = clickWav();
  if (process.argv.includes('--check')) {
    let same;
    try {
      same = readFileSync(FIXTURE_PATH).equals(bytes);
    } catch {
      same = false;
    }
    if (!same) {
      console.error(
        `gen-fixture-wav: ${FIXTURE_PATH} differs from the generator. Fix: node scripts/gen-fixture-wav.mjs`,
      );
      process.exit(1);
    }
    console.log('gen-fixture-wav: ok');
  } else {
    mkdirSync(dirname(FIXTURE_PATH), { recursive: true });
    writeFileSync(FIXTURE_PATH, bytes);
    console.log(`gen-fixture-wav: wrote ${FIXTURE_PATH} (${bytes.length} bytes)`);
  }
}
